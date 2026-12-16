"""Owner approval queue — Phase 2 of the approved owner/staff/team permission
model (docs/design/2026-12-06-owner-staff-permissions.md).

Sensitive actions never apply for staff/team leads: they insert a
'pending_changes' row, the bot DMs the server owner Accept/Reject, and the
change is applied through the same code path as a normal action only after the
owner accepts. Creator actions bypass the queue (the creator is an approver
too); the Discord server owner is the approver and therefore also bypasses.

The dashboard mirrors the kind strings and labels in dashboard/lib/approvals.ts;
tests/test_approvals.py reads that file and asserts the two lists agree.

Nothing here raises out of a command path or a background loop: a broken
database logs and the next pass retries.
"""

import asyncio
import inspect
import json
from datetime import datetime, timedelta, timezone

import discord

import database

# ---------------------------------------------------------------- constants

# Exactly the approved harmful list. Mirrors dashboard/lib/approvals.ts.
KINDS = (
    "delete_team",
    "roster_wipe",
    "remove_staff",
    "alias_bulk",
    "reset_war_attacks",
    "change_plan",
    "change_channels",
    "team_mass",
)

KIND_LABELS = {
    "delete_team": "Delete team",
    "roster_wipe": "Wipe or rename roster",
    "remove_staff": "Remove server staff",
    "alias_bulk": "Bulk alias rename/remove",
    "reset_war_attacks": "Reset war attacks",
    "change_plan": "Change or cancel plan",
    "change_channels": "Change server channels",
    "team_mass": "Mass team action",
}

STATUS_LABELS = {
    "pending": "Waiting for the owner",
    "approved": "Approved",
    "rejected": "Rejected",
    "expired": "Expired (48 h)",
    "failed": "Could not be applied",
}

APPROVAL_WINDOW = timedelta(hours=48)
DISPATCH_SECONDS = 30
APPLY_SECONDS = 20

QUEUED_REPLY = ("⏳ Sent to the server owner for approval. The change applies "
                "only if they accept.")
FAILED_REPLY = "❌ Could not send this change for approval. Nothing was applied."

_PLAN_STATUSES = ("premium", "trial", "expired")
_TEAM_CHANNEL_FIELDS = (
    "name", "war_channel_id", "team_role_id", "race_channel_id", "race_role_id",
)
_GUILD_CHANNEL_FIELDS = ("maze_channel_id", "absence_channel_id")


class ApprovalError(Exception):
    """A user-facing reason an applier could not apply a change."""


# ----------------------------------------------------------------- helpers


def _client():
    """The service-role Supabase client (read at call time for the test fakes)."""
    return database.supabase


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(value):
    return database._parse_timestamp(value)


def _int(value, field):
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        raise ApprovalError(f"Missing or invalid {field}.")
    if number <= 0:
        raise ApprovalError(f"Missing or invalid {field}.")
    return number


def _optional_int(value, field):
    if value is None or str(value).strip() in ("", "none", "null"):
        return None
    return _int(value, field)


def _text(value, field, limit=400):
    text = str(value or "").strip()
    if not text:
        raise ApprovalError(f"Missing {field}.")
    return text[:limit]


def _id_or_none(value):
    if value is None or str(value).strip() in ("", "none", "null"):
        return None
    return _int(value, "Discord id")


def is_queue_bypass(member) -> bool:
    """Creator and the Discord server owner act directly; nobody else does."""
    if database.is_creator(member):
        return True
    guild = getattr(member, "guild", None)
    if guild is None:
        return False
    owner_id = getattr(guild, "owner_id", None)
    if owner_id is None:
        owner_id = getattr(getattr(guild, "owner", None), "id", None)
    try:
        return owner_id is not None and int(owner_id) == int(member.id)
    except (AttributeError, TypeError, ValueError):
        return False


# --------------------------------------------------------- payload validation


def validate_payload(kind: str, payload) -> str | None:
    """The reason this payload cannot be queued/applied, or None when valid.

    The dashboard validates its request body too; this is the bot's independent
    check, run before queueing AND again before applying a row.
    """
    if kind not in KINDS:
        return "Unknown approval action."
    if not isinstance(payload, dict):
        return "Missing the action details."
    try:
        _VALIDATORS[kind](payload)
    except ApprovalError as exc:
        return str(exc)
    except Exception:
        return "Invalid action details."
    return None


def _validate_delete_team(payload):
    _int(payload.get("team_id"), "team id")


def _validate_roster_wipe(payload):
    _int(payload.get("team_id"), "team id")
    mode = str(payload.get("mode") or "").strip().lower()
    if mode not in ("wipe", "rename"):
        raise ApprovalError("Mode must be wipe or rename.")
    if mode == "rename":
        _text(payload.get("new_name"), "new team name", 100)


def _validate_remove_staff(payload):
    _int(payload.get("discord_id"), "Discord id")


def _validate_alias_bulk(payload):
    action = str(payload.get("action") or "").strip().lower()
    if action not in ("remove", "rename"):
        raise ApprovalError("Action must be remove or rename.")
    aliases = payload.get("aliases")
    if not isinstance(aliases, list) or not aliases:
        raise ApprovalError("No aliases given.")
    if action == "rename" and len(aliases) != 1:
        raise ApprovalError("A bulk rename changes exactly one alias.")
    for entry in aliases:
        if not isinstance(entry, dict):
            raise ApprovalError("Invalid alias entry.")
        _text(entry.get("alias_name"), "alias name", 100)
        _id_or_none(entry.get("discord_id"))
    if action == "rename":
        _text(payload.get("new_name"), "new alias name", 100)


def _validate_reset_war_attacks(payload):
    _int(payload.get("channel_id"), "channel id")
    _text(payload.get("alias"), "player alias", 100)
    _id_or_none(payload.get("discord_id"))


def _validate_change_plan(payload):
    action = str(payload.get("action") or "").strip().lower()
    if action not in ("change", "cancel"):
        raise ApprovalError("Plan action must be change or cancel.")
    if action == "cancel":
        return
    if not any(key in payload for key in
               ("plan", "premium_status", "premium_ends_at", "max_teams")):
        raise ApprovalError("No plan fields to change.")
    if "premium_status" in payload:
        if payload.get("premium_status") not in _PLAN_STATUSES:
            raise ApprovalError("Unknown premium status.")
    if "premium_ends_at" in payload and payload.get("premium_ends_at") is not None:
        if _parse_ts(payload.get("premium_ends_at")) is None:
            raise ApprovalError("Invalid premium end date.")
    if "max_teams" in payload and payload.get("max_teams") is not None:
        try:
            value = int(payload.get("max_teams"))
        except (TypeError, ValueError):
            raise ApprovalError("Invalid team limit.")
        if value < 0:
            raise ApprovalError("Invalid team limit.")


def _validate_change_channels(payload):
    team_id = payload.get("team_id")
    if team_id is not None:
        _int(team_id, "team id")
        keys = [key for key in _TEAM_CHANNEL_FIELDS if key in payload]
        if not keys:
            raise ApprovalError("No channel fields to change.")
        if "name" in payload:
            _text(payload.get("name"), "team name", 100)
        for key in _TEAM_CHANNEL_FIELDS:
            if key != "name" and key in payload:
                _optional_int(payload.get(key), key.replace("_", " "))
        return
    keys = [key for key in _GUILD_CHANNEL_FIELDS if key in payload]
    if not keys:
        raise ApprovalError("No channel fields to change.")
    for key in _GUILD_CHANNEL_FIELDS:
        if key in payload:
            _optional_int(payload.get(key), key.replace("_", " "))


def _validate_team_mass(payload):
    _int(payload.get("team_id"), "team id")
    add = payload.get("add") or []
    remove = payload.get("remove") or []
    if not isinstance(add, list) or not isinstance(remove, list):
        raise ApprovalError("Member lists must be lists.")
    if not add and not remove:
        raise ApprovalError("No members to add or remove.")
    for value in add + remove:
        _int(value, "Discord id")


_VALIDATORS = {
    "delete_team": _validate_delete_team,
    "roster_wipe": _validate_roster_wipe,
    "remove_staff": _validate_remove_staff,
    "alias_bulk": _validate_alias_bulk,
    "reset_war_attacks": _validate_reset_war_attacks,
    "change_plan": _validate_change_plan,
    "change_channels": _validate_change_channels,
    "team_mass": _validate_team_mass,
}


# ------------------------------------------------------------- queue writes


def queue_change(guild_id, actor_discord_id, kind, payload: dict, summary: str):
    """Insert one pending_changes row and return its id (None on failure)."""
    if kind not in KINDS:
        print(f"Approval queue: refusing unknown kind {kind!r}")
        return None
    # A repeat request for the same action replaces the older pending one instead
    # of stacking a second DM on the owner (design: "a repeat request replaces the
    # old one"). The replaced row was never decided, so deleting it loses nothing.
    try:
        existing = _client().table("pending_changes").select(
            "id,kind,payload").eq("guild_id", int(guild_id)).eq(
            "actor_discord_id", int(actor_discord_id)).eq(
            "status", "pending").execute()
        wanted = json.dumps(dict(payload or {}), sort_keys=True, default=str)
        for old in existing.data or []:
            if old.get("kind") != kind:
                continue
            if json.dumps(old.get("payload") or {}, sort_keys=True, default=str) != wanted:
                continue
            _client().table("pending_changes").delete().eq(
                "id", old.get("id")).eq("status", "pending").execute()
    except Exception as exc:
        # Replacement is an optimisation; a failure must not block the request.
        print(f"Approval queue replace failed: {exc!r}")
    row = {
        "guild_id": int(guild_id),
        "actor_discord_id": int(actor_discord_id),
        "kind": kind,
        "payload": dict(payload or {}),
        "summary": str(summary or KIND_LABELS[kind])[:400],
        "status": "pending",
        "created_at": _now().isoformat(),
    }
    try:
        res = _client().table("pending_changes").insert(row).execute()
    except Exception as exc:
        print(f"Approval queue insert failed: {exc!r}")
        return None
    data = res.data or []
    if not data or data[0].get("id") is None:
        print("Approval queue insert returned no row id")
        return None
    try:
        return int(data[0]["id"])
    except (TypeError, ValueError):
        print(f"Approval queue insert returned a bad id: {data[0].get('id')!r}")
        return None


async def _run(apply):
    """Run a sync or async apply callable."""
    if apply is None:
        raise ApprovalError("Nothing to apply.")
    if inspect.iscoroutinefunction(apply):
        return await apply()
    result = await asyncio.to_thread(apply)
    if inspect.isawaitable(result):
        return await result
    return result


async def maybe_queue(member, kind, payload, summary, apply):
    """Apply directly for creator/owner, otherwise queue.

    Returns "applied" when apply ran successfully, "queued" when a row was
    inserted, "failed" when the payload is invalid or the queue write failed.
    Discord Administrator / Manage Server is deliberately NOT a bypass: that is
    the rogue-staff case this queue exists for.
    """
    guild = getattr(member, "guild", None)
    if guild is None:
        print("Approval queue: action outside a server")
        return "failed"
    error = validate_payload(kind, payload)
    if error:
        print(f"Approval queue: refused {kind}: {error}")
        return "failed"
    if is_queue_bypass(member):
        try:
            await _run(apply)
        except ApprovalError as exc:
            print(f"Approval bypass {kind} failed: {exc}")
            return "failed"
        except Exception as exc:
            print(f"Approval bypass {kind} failed: {exc!r}")
            return "failed"
        return "applied"
    change_id = await asyncio.to_thread(
        queue_change, guild.id, member.id, kind, payload, summary)
    return "queued" if change_id is not None else "failed"


async def queue_sensitive(ctx_or_member, kind, payload, summary, apply):
    """maybe_queue plus the "sent to the owner" reply for commands.

    ctx_or_member may be a commands.Context (replies are sent) or a plain
    member. apply is only called on the creator/owner bypass.
    """
    member = getattr(ctx_or_member, "author", ctx_or_member)
    status = await maybe_queue(member, kind, payload, summary, apply)
    send = getattr(ctx_or_member, "send", None)
    if send is not None:
        try:
            if status == "queued":
                await send(QUEUED_REPLY)
            elif status == "failed":
                await send(FAILED_REPLY)
        except Exception as exc:
            print(f"Approval queue reply failed: {exc!r}")
    return status


# ------------------------------------------------------------- owner DMs


def _row_created(row):
    return _parse_ts(row.get("created_at"))


def _bot_guilds(bot):
    return list(getattr(bot, "guilds", []) or [])


def _build_owner_embed(row, guild) -> discord.Embed:
    kind = row.get("kind")
    label = KIND_LABELS.get(kind, kind or "Change")
    created = _row_created(row)
    expires = (created + APPROVAL_WINDOW) if created else None
    actor_id = row.get("actor_discord_id")
    name = None
    if guild is not None:
        try:
            member = guild.get_member(int(actor_id))
        except (TypeError, ValueError):
            member = None
        if member is not None:
            name = member.display_name
    who = f"{name} ({actor_id})" if name else f"<@{actor_id}> ({actor_id})"
    embed = discord.Embed(
        title=f"🔐 Approval needed — {label}",
        description=str(row.get("summary") or label)[:400],
        color=discord.Color.orange(),
    )
    embed.add_field(name="Requested by", value=who, inline=False)
    if expires is not None:
        embed.add_field(
            name="Expires",
            value=f"{expires.strftime('%Y-%m-%d %H:%M')} UTC (48 h)",
            inline=False,
        )
    embed.set_footer(
        text="Accept applies the change now. Reject or ignore discards it.")
    return embed


def _decision_embed(row, decision, decider_id) -> discord.Embed:
    label = KIND_LABELS.get(row.get("kind"), row.get("kind") or "Change")
    if decision == "accept":
        title = f"✅ Approved — {label}"
        color = discord.Color.green()
    else:
        title = f"❌ Rejected — {label}"
        color = discord.Color.red()
    embed = discord.Embed(title=title, description=str(row.get("summary") or "")[:400],
                          color=color)
    embed.add_field(name="Decided by", value=f"<@{decider_id}>", inline=False)
    if decision == "accept":
        embed.set_footer(text="The bot is applying this change now.")
    else:
        embed.set_footer(text="Nothing was applied.")
    return embed


def _fetch_change(change_id):
    res = _client().table("pending_changes").select("*").eq(
        "id", int(change_id)).limit(1).execute()
    return res.data[0] if res.data else None


def _pending_rows():
    try:
        res = _client().table("pending_changes").select("*").eq(
            "status", "pending").order("created_at").execute()
    except Exception as exc:
        print(f"Approval queue pending lookup failed: {exc!r}")
        return []
    return res.data or []


def _approved_rows():
    try:
        res = _client().table("pending_changes").select("*").eq(
            "status", "approved").order("created_at").execute()
    except Exception as exc:
        print(f"Approval queue approved lookup failed: {exc!r}")
        return []
    return res.data or []


def expire_pending(now=None):
    """Mark still-pending rows older than 48 h as expired. Returns their ids."""
    now = now or _now()
    cutoff = now - APPROVAL_WINDOW
    expired = []
    for row in _pending_rows():
        created = _row_created(row)
        if created is None or created >= cutoff:
            continue
        try:
            res = _client().table("pending_changes").update({
                "status": "expired",
                "decided_at": now.isoformat(),
                "error": "Expired",
            }).eq("id", row.get("id")).eq("status", "pending").execute()
        except Exception as exc:
            print(f"Approval expiry write failed for {row.get('id')}: {exc!r}")
            continue
        if res.data:
            expired.append(row.get("id"))
    return expired


async def decide_change(change_id, decider, decision, guild=None, now=None):
    """Accept/reject one request under the owner/creator, 48 h state machine.

    Returns {"ok", "status", "message", "row"}; status is one of
    "decided", "missing", "already", "expired", "denied".
    """
    now = now or _now()
    decision = str(decision or "").strip().lower()
    if decision not in ("accept", "reject"):
        return {"ok": False, "status": "missing",
                "message": "Unknown decision.", "row": None}
    row = await asyncio.to_thread(_fetch_change, change_id)
    if row is None:
        return {"ok": False, "status": "missing",
                "message": "This request no longer exists.", "row": None}
    if row.get("status") != "pending":
        return {"ok": False, "status": "already",
                "message": "This request was already decided or has expired.",
                "row": row}
    created = _row_created(row)
    if created is not None and created + APPROVAL_WINDOW < now:
        try:
            await asyncio.to_thread(
                lambda: _client().table("pending_changes").update({
                    "status": "expired",
                    "decided_at": now.isoformat(),
                    "error": "Expired",
                }).eq("id", change_id).eq("status", "pending").execute())
        except Exception as exc:
            print(f"Approval expiry write failed for {change_id}: {exc!r}")
        row["status"] = "expired"
        return {"ok": False, "status": "expired",
                "message": "This request expired after 48 hours. Nothing was applied.",
                "row": row}
    if not _can_decide(decider, guild):
        return {"ok": False, "status": "denied",
                "message": "Only the server owner can decide this request.",
                "row": row}
    status = "approved" if decision == "accept" else "rejected"
    try:
        res = await asyncio.to_thread(
            lambda: _client().table("pending_changes").update({
                "status": status,
                "decided_at": now.isoformat(),
                "decided_by": int(decider.id),
            }).eq("id", change_id).eq("status", "pending").execute())
    except Exception as exc:
        print(f"Approval decision write failed for {change_id}: {exc!r}")
        return {"ok": False, "status": "missing",
                "message": "Could not save the decision. Try again.", "row": row}
    if not res.data:
        return {"ok": False, "status": "already",
                "message": "This request was already decided or has expired.",
                "row": row}
    row = dict(res.data[0])
    message = ("Approved — the change is being applied." if status == "approved"
               else "Rejected — nothing was applied.")
    return {"ok": True, "status": "decided", "message": message, "row": row}


def _can_decide(member, guild) -> bool:
    if database.is_creator(member):
        return True
    if guild is None:
        return False
    owner_id = getattr(guild, "owner_id", None)
    try:
        return owner_id is not None and int(owner_id) == int(member.id)
    except (AttributeError, TypeError, ValueError):
        return False


class DecisionButton(discord.ui.Button):
    """One Accept/Reject button; custom_id carries the pending_changes id."""

    def __init__(self, change_id, decision):
        if decision == "accept":
            super().__init__(label="Accept", style=discord.ButtonStyle.success,
                             custom_id=f"approval:accept:{int(change_id)}")
        else:
            super().__init__(label="Reject", style=discord.ButtonStyle.danger,
                             custom_id=f"approval:reject:{int(change_id)}")
        self.change_id = int(change_id)
        self.decision = decision

    async def callback(self, interaction):
        await handle_decision(interaction, self.change_id, self.decision)


class ApprovalView(discord.ui.View):
    """The owner's Accept/Reject prompt. One view per pending row.

    The live DM uses the 48 h timeout (matching the queue window); the same
    class is registered with timeout=None on startup so buttons in DMs sent
    before a restart keep working (discord.py only dispatches persistent views).
    """

    def __init__(self, change_id, *, timeout=APPROVAL_WINDOW.total_seconds()):
        super().__init__(timeout=timeout)
        self.change_id = int(change_id)
        self.add_item(DecisionButton(self.change_id, "accept"))
        self.add_item(DecisionButton(self.change_id, "reject"))


async def _edit_decision_message(interaction, embed):
    response = getattr(interaction, "response", None)
    edit = getattr(response, "edit_message", None)
    if edit is not None:
        try:
            await edit(embed=embed, view=None)
            return
        except Exception as exc:
            print(f"Approval decision edit failed, trying edit_original_response: {exc!r}")
    try:
        await interaction.edit_original_response(embed=embed)
    except Exception as exc:
        print(f"Approval decision message update failed: {exc!r}")


async def _reply(interaction, message):
    try:
        await interaction.response.send_message(message, ephemeral=True)
    except Exception:
        try:
            await interaction.followup.send(message, ephemeral=True)
        except Exception as exc:
            print(f"Approval decision reply failed: {exc!r}")


async def handle_decision(interaction, change_id, decision):
    """A button click: authorise, decide, then edit the DM with the outcome."""
    row = await asyncio.to_thread(_fetch_change, change_id)
    guild = getattr(interaction, "guild", None)
    if guild is None and row is not None:
        client = getattr(interaction, "client", None)
        get_guild = getattr(client, "get_guild", None)
        if get_guild is not None:
            try:
                guild = get_guild(int(row.get("guild_id")))
            except (TypeError, ValueError):
                guild = None
    result = await decide_change(change_id, interaction.user, decision, guild=guild)
    if not result["ok"]:
        await _reply(interaction, result["message"])
        return result
    await _edit_decision_message(interaction, _decision_embed(
        result["row"], decision, interaction.user.id))
    return result


def _owner_of(guild):
    owner_id = getattr(guild, "owner_id", None)
    if owner_id is None:
        owner_id = getattr(getattr(guild, "owner", None), "id", None)
    if owner_id is None:
        return None
    member = guild.get_member(owner_id)
    if member is not None:
        return member
    owner = getattr(guild, "owner", None)
    if owner is not None and getattr(owner, "id", None) == owner_id:
        return owner
    return None


async def _notify_owner(guild, row, now) -> bool:
    owner = _owner_of(guild)
    if owner is None:
        print(f"Approval queue: no owner member cached for guild {guild.id}")
        return False
    try:
        await owner.send(embed=_build_owner_embed(row, guild),
                         view=ApprovalView(row.get("id")))
    except Exception as exc:
        # DMs closed: leave notified_at NULL so the next pass retries; the 48 h
        # expiry still discards it if the owner never opens DMs.
        print(f"Approval queue DM failed for request {row.get('id')}: {exc!r}")
        return False
    try:
        await asyncio.to_thread(
            lambda: _client().table("pending_changes").update({
                "notified_at": now.isoformat(),
            }).eq("id", row.get("id")).eq("status", "pending").execute())
    except Exception as exc:
        print(f"Approval queue notified_at write failed for {row.get('id')}: {exc!r}")
    return True


async def dispatch_once(bot, now=None) -> dict:
    """Expire old pending rows, then DM the owner about unnotified ones."""
    now = now or _now()
    expired = await asyncio.to_thread(expire_pending, now)
    sent = 0
    guilds = {int(guild.id): guild for guild in _bot_guilds(bot)}
    for row in await asyncio.to_thread(_pending_rows):
        if row.get("notified_at"):
            continue
        try:
            guild_id = int(row.get("guild_id"))
        except (TypeError, ValueError):
            continue
        guild = guilds.get(guild_id)
        if guild is None:
            continue  # never DM for a server the bot is not in
        if await _notify_owner(guild, row, now):
            sent += 1
    return {"expired": len(expired), "notified": sent}


async def register_persistent_views(bot) -> int:
    """Re-register the buttons of already-sent DMs after a restart."""
    try:
        rows = await asyncio.to_thread(_pending_rows)
    except Exception as exc:
        print(f"Approval persistent-view lookup failed: {exc!r}")
        return 0
    guild_ids = {int(guild.id) for guild in _bot_guilds(bot)}
    registered = 0
    for row in rows:
        if not row.get("notified_at"):
            continue
        try:
            guild_id = int(row.get("guild_id"))
        except (TypeError, ValueError):
            continue
        if guild_id not in guild_ids:
            continue
        try:
            bot.add_view(ApprovalView(row.get("id"), timeout=None))
            registered += 1
        except Exception as exc:
            print(f"Approval persistent view failed for {row.get('id')}: {exc!r}")
    return registered


# --------------------------------------------------------------- appliers


def _guild_team(guild_id, team_id):
    res = _client().table("teams").select("*").eq(
        "id", team_id).eq("guild_id", guild_id).limit(1).execute()
    team = res.data[0] if res.data else None
    if team is None:
        raise ApprovalError("That team no longer exists in this server.")
    return team


def _apply_delete_team(guild_id, payload):
    team_id = _int(payload.get("team_id"), "team id")
    _guild_team(guild_id, team_id)
    # The dashboard's delete relies on the FK cascade; do the children first so
    # the same code path is explicit and works on every deployment.
    _client().table("team_players").delete().eq("team_id", team_id).execute()
    _client().table("team_captains").delete().eq("team_id", team_id).execute()
    res = _client().table("teams").delete().eq(
        "id", team_id).eq("guild_id", guild_id).execute()
    if not res.data:
        raise ApprovalError("Could not delete that team.")
    database.clear_team_cache(guild_id)


def _apply_roster_wipe(guild_id, payload):
    team_id = _int(payload.get("team_id"), "team id")
    team = _guild_team(guild_id, team_id)
    mode = str(payload.get("mode") or "").strip().lower()
    if mode == "wipe":
        _client().table("team_players").delete().eq("team_id", team_id).execute()
        database.clear_team_cache(guild_id)
        return
    if mode != "rename":
        raise ApprovalError("Mode must be wipe or rename.")
    new_name = _text(payload.get("new_name"), "new team name", 100)
    if new_name.strip().lower() == (team.get("name") or "").strip().lower():
        return
    res = _client().table("teams").update({"name": new_name}).eq(
        "id", team_id).eq("guild_id", guild_id).execute()
    if not res.data:
        raise ApprovalError("Could not rename that team.")
    database.clear_team_cache(guild_id)


def _apply_remove_staff(guild_id, payload):
    discord_id = _int(payload.get("discord_id"), "Discord id")
    _client().table("guild_staff").delete().eq(
        "guild_id", guild_id).eq("discord_id", discord_id).execute()
    database.clear_guild_staff_cache()


def _apply_alias_bulk(guild_id, payload):
    action = str(payload.get("action") or "").strip().lower()
    aliases = payload.get("aliases") or []
    if action == "remove":
        failures = []
        for entry in aliases:
            try:
                database.delete_aliases(guild_id, [entry])
            except Exception as exc:
                failures.append(f"{entry.get('alias_name')}: {exc}")
        if failures:
            raise ApprovalError(
                f"Removed {len(aliases) - len(failures)} alias(es); "
                f"failed: {'; '.join(failures)[:300]}")
        return
    if action != "rename":
        raise ApprovalError("Action must be remove or rename.")
    if len(aliases) != 1:
        raise ApprovalError("A bulk rename changes exactly one alias.")
    entry = aliases[0]
    error = database.rename_alias(
        guild_id, entry.get("alias_name"), payload.get("new_name"))
    if error:
        raise ApprovalError(error.replace("❌ ", "").strip())
    database.clear_team_cache(guild_id)


def _normalise_entries(entries):
    out = []
    for entry in entries or []:
        if isinstance(entry, dict):
            out.append(dict(entry))
        else:
            out.append({"name": str(entry or "")})
    return out


def _entry_matches(entry, discord_id, names):
    if isinstance(entry, dict):
        if discord_id is not None and entry.get("id") is not None:
            try:
                if int(entry["id"]) == int(discord_id):
                    return True
            except (TypeError, ValueError):
                pass
        return (entry.get("name") or "").strip().lower() in names
    return str(entry or "").strip().lower() in names


def _apply_reset_war_attacks(guild_id, payload):
    """Mirror dashboard/lib/data.ts resetPlayerAttacks (audit rows included)."""
    channel_id = _int(payload.get("channel_id"), "channel id")
    alias = _text(payload.get("alias"), "player alias", 100)
    discord_id = _id_or_none(payload.get("discord_id"))

    res = _client().table("wars").select("*").eq(
        "channel_id", channel_id).eq("guild_id", guild_id).eq(
        "is_active", True).limit(1).execute()
    war = res.data[0] if res.data else None
    if war is None:
        raise ApprovalError("No active war in that channel.")

    names = {alias.strip().lower()}
    if discord_id is not None:
        aliases = _client().table("aliases").select(
            "alias_name, discord_id").eq("guild_id", guild_id).execute()
        for row in aliases.data or []:
            try:
                same = int(row.get("discord_id")) == discord_id
            except (TypeError, ValueError):
                same = False
            if same and row.get("alias_name"):
                names.add(str(row["alias_name"]).strip().lower())

    counts = war.get("attack_counts") or {}
    new_counts = {}
    removed = []
    for name, raw in counts.items():
        if str(name or "").strip().lower() in names:
            try:
                value = int(raw)
            except (TypeError, ValueError):
                value = 0
            removed.append({"name": name, "count": value})
        else:
            new_counts[name] = raw

    audit = [{
        "guild_id": guild_id,
        "channel_id": channel_id,
        "war_start": war.get("war_start"),
        "discord_id": discord_id,
        "player_name": entry["name"],
        "attacks": -entry["count"],
        "source": "staff",
    } for entry in removed if entry["count"] > 0]

    inserted_ids = []
    for row in audit:
        try:
            inserted = _client().table("war_logs").insert(row).execute()
        except Exception as exc:
            raise ApprovalError(f"Could not record the attack reset: {exc}")
        for item in inserted.data or []:
            if item.get("id") is not None:
                inserted_ids.append(item["id"])

    missing_excluded = [
        entry for entry in _normalise_entries(war.get("missing_excluded"))
        if not _entry_matches(entry, discord_id, names)
    ]
    missing_list = _normalise_entries(war.get("missing_list"))
    if war.get("is_active"):
        already = any(_entry_matches(entry, discord_id, names)
                      for entry in missing_list)
        if not already:
            entry = {"name": alias.strip().lower()}
            if discord_id is not None:
                entry["id"] = str(discord_id)
            missing_list.append(entry)

    patch = {
        "attack_counts": new_counts,
        "missing_list": missing_list,
        "missing_excluded": missing_excluded,
    }
    try:
        updated = _client().table("wars").update(patch).eq(
            "channel_id", channel_id).eq("guild_id", guild_id).execute()
    except Exception as exc:
        updated = None
        print(f"War attack reset update failed: {exc!r}")
    if updated is None or not updated.data:
        if inserted_ids:
            try:
                _client().table("war_logs").delete().in_(
                    "id", inserted_ids).execute()
            except Exception:
                pass
        raise ApprovalError("Could not clear the war attack counts.")


def _apply_change_plan(guild_id, payload):
    action = str(payload.get("action") or "").strip().lower()
    update = {}
    if action == "cancel":
        update = {"premium_status": "expired", "plan": None}
    elif action == "change":
        if "plan" in payload:
            plan = payload.get("plan")
            if plan is not None and not isinstance(plan, str):
                raise ApprovalError("Invalid plan id.")
            update["plan"] = plan or None
        if "premium_status" in payload:
            status = payload.get("premium_status")
            if status not in _PLAN_STATUSES:
                raise ApprovalError("Unknown premium status.")
            update["premium_status"] = status
        if "premium_ends_at" in payload:
            ends = payload.get("premium_ends_at")
            if ends is None:
                update["premium_ends_at"] = None
            else:
                parsed = _parse_ts(ends)
                if parsed is None:
                    raise ApprovalError("Invalid premium end date.")
                update["premium_ends_at"] = parsed.isoformat()
        if "max_teams" in payload:
            if payload.get("max_teams") is None:
                update["max_teams"] = None
            else:
                try:
                    update["max_teams"] = int(payload["max_teams"])
                except (TypeError, ValueError):
                    raise ApprovalError("Invalid team limit.")
        if not update:
            raise ApprovalError("No plan fields to change.")
    else:
        raise ApprovalError("Plan action must be change or cancel.")
    res = _client().table("guilds").update(update).eq(
        "guild_id", guild_id).execute()
    if not res.data:
        raise ApprovalError("That server is not in the database.")


def _apply_change_channels(guild_id, payload):
    team_id = payload.get("team_id")
    if team_id is not None:
        team_id = _int(team_id, "team id")
        team = _guild_team(guild_id, team_id)
        update = {}
        if "name" in payload:
            update["name"] = _text(payload.get("name"), "team name", 100)
        for field in ("war_channel_id", "team_role_id", "race_channel_id", "race_role_id"):
            if field in payload:
                update[field] = _optional_int(
                    payload.get(field), field.replace("_", " "))
        if not update:
            raise ApprovalError("No channel fields to change.")
        res = _client().table("teams").update(update).eq(
            "id", team_id).eq("guild_id", guild_id).execute()
        if not res.data:
            raise ApprovalError("Could not update that team.")
        if "team_role_id" in update:
            war_channel = update.get("war_channel_id", team.get("war_channel_id"))
            if war_channel is not None:
                _client().table("wars").update({
                    "team_role_id": update["team_role_id"],
                }).eq("channel_id", war_channel).eq("guild_id", guild_id).execute()
        database.clear_team_cache(guild_id)
        return
    update = {}
    for field in _GUILD_CHANNEL_FIELDS:
        if field in payload:
            update[field] = _optional_int(
                payload.get(field), field.replace("_", " "))
    if not update:
        raise ApprovalError("No channel fields to change.")
    res = _client().table("guilds").update(update).eq(
        "guild_id", guild_id).execute()
    if not res.data:
        raise ApprovalError("That server is not in the database.")


def _apply_team_mass(guild_id, payload):
    team_id = _int(payload.get("team_id"), "team id")
    _guild_team(guild_id, team_id)
    add = payload.get("add") or []
    remove = payload.get("remove") or []
    failures = []
    changed = 0
    for value in remove:
        try:
            discord_id = _int(value, "Discord id")
            if database.remove_team_player(guild_id, team_id, discord_id):
                changed += 1
        except Exception as exc:
            failures.append(f"remove {value}: {exc}")
    for value in add:
        try:
            discord_id = _int(value, "Discord id")
            database.set_team_player(guild_id, team_id, discord_id)
            changed += 1
        except Exception as exc:
            failures.append(f"add {value}: {exc}")
    if failures:
        raise ApprovalError(
            f"Applied {changed} roster change(s); failed: "
            f"{'; '.join(failures)[:300]}")
    database.clear_team_cache(guild_id)


APPLIERS = {
    "delete_team": _apply_delete_team,
    "roster_wipe": _apply_roster_wipe,
    "remove_staff": _apply_remove_staff,
    "alias_bulk": _apply_alias_bulk,
    "reset_war_attacks": _apply_reset_war_attacks,
    "change_plan": _apply_change_plan,
    "change_channels": _apply_change_channels,
    "team_mass": _apply_team_mass,
}


def apply_approved(change, guild_id=None) -> None:
    """Run one approved row's applier (used by the loop and by tests)."""
    kind = change.get("kind")
    payload = change.get("payload") or {}
    error = validate_payload(kind, payload)
    if error:
        raise ApprovalError(error)
    applier = APPLIERS.get(kind)
    if applier is None:
        raise ApprovalError("Unknown approval action.")
    applier(guild_id if guild_id is not None else int(change.get("guild_id")),
            payload)


# --------------------------------------------------------------- apply loop


async def _mark_row(change_id, fields, *, expected_status):
    return await asyncio.to_thread(
        lambda: _client().table("pending_changes").update(fields)
        .eq("id", change_id).eq("status", expected_status).execute())


async def apply_once(bot, now=None) -> dict:
    """Apply approved rows for servers the bot is in. Never raises."""
    now = now or _now()
    guild_ids = {int(guild.id) for guild in _bot_guilds(bot)}
    applied, failed = 0, 0
    for row in await asyncio.to_thread(_approved_rows):
        if row.get("applied_at"):
            continue
        change_id = row.get("id")
        try:
            guild_id = int(row.get("guild_id"))
        except (TypeError, ValueError):
            continue
        if guild_id not in guild_ids:
            continue  # only ever apply for servers the bot is in
        try:
            await asyncio.to_thread(apply_approved, row, guild_id)
        except ApprovalError as exc:
            message = str(exc)
        except Exception as exc:
            message = f"{exc!r}"
        else:
            await _mark_row(change_id,
                            {"applied_at": now.isoformat(), "error": None},
                            expected_status="approved")
            applied += 1
            continue
        await _mark_row(change_id, {"status": "failed", "error": message[:500]},
                        expected_status="approved")
        failed += 1
    return {"applied": applied, "failed": failed}


# ------------------------------------------------------------------ loops


async def dispatch_loop(bot, interval=DISPATCH_SECONDS):
    await bot.wait_until_ready()
    while not bot.is_closed():
        try:
            await dispatch_once(bot)
        except Exception as exc:
            print(f"Approval dispatch loop failed: {exc!r}")
        await asyncio.sleep(interval)


async def apply_loop(bot, interval=APPLY_SECONDS):
    await bot.wait_until_ready()
    while not bot.is_closed():
        try:
            await apply_once(bot)
        except Exception as exc:
            print(f"Approval apply loop failed: {exc!r}")
        await asyncio.sleep(interval)
