import shlex

import discord
import approvals
from discord.ext import commands
from database import (supabase, is_staff_member, has_feature, feature_denied,
                      ensure_user, prune_departed_aliases,
                      rename_alias, sync_member_aliases, get_team_member_scope,
                      apply_alias_renames)
from alias_logic import player_member_ids, plan_alias_renames
import asyncio


# Discord hard-caps message content at 2000 chars; stay a little under it so the
# title line, fenced block and hint always fit in one copyable message.
MAX_MESSAGE_LENGTH = 1900


def _fenced_pages(title, lines, hint=None, limit=5):
    """Render ``lines`` as fenced code-block messages that fit Discord's cap.

    Returns ``(messages, truncated)``. The title and hint stay as normal text
    around the block; only the block itself is split, so long-pressing the
    block lets mobile users copy the IDs.
    """
    footer = f"\n{hint}" if hint else ""
    # Reserve room for the title, the " — i/n" marker, both fences and the hint.
    budget = max(MAX_MESSAGE_LENGTH - len(title) - len(footer) - 30, 200)
    pages, page, size = [], [], 0
    for line in lines:
        addition = len(line) + 1
        if page and size + addition > budget:
            pages.append(page)
            page, size = [], 0
        page.append(line)
        size += addition
    pages.append(page)
    shown = pages[:limit]
    messages = [
        f"{title} — {i}/{len(shown)}\n```\n" + "\n".join(page) + f"\n```{footer}"
        for i, page in enumerate(shown, 1)
    ]
    return messages, len(pages) > limit


def _alias_words(text):
    """Normalise a (possibly quoted) alias argument the way rename already does."""
    try:
        return " ".join(shlex.split(text or "")).strip().lower()
    except ValueError:
        return (text or "").strip().lower()

ALIAS_PREVIEW_LIMIT = 1100


def _guild_member_rows(guild):
    """Member dicts the alias planner needs, taken from Discord's cache."""
    return [
        {
            "discord_id": member.id,
            "display_name": member.display_name,
            "username": member.name,
            "bot": member.bot,
            "role_ids": [role.id for role in getattr(member, "roles", []) or []],
        }
        for member in getattr(guild, "members", []) or []
    ]


def _alias_preview_names(rows, limit=ALIAS_PREVIEW_LIMIT):
    """The pending aliases as one alphabetical, comma-separated line."""
    names = sorted(row["alias_name"] for row in rows)
    shown, size = [], 0
    for name in names:
        token = f"`{name}`"
        extra = len(token) + (2 if shown else 0)
        if shown and size + extra > limit:
            break
        shown.append(token)
        size += extra
    text = ", ".join(shown)
    if len(shown) < len(names):
        text += f" …and {len(names) - len(shown)} more"
    return text


def _alias_sync_notes(result, explicit, skipped):
    """Warning lines shared by the preview and the post-confirm reply."""
    notes = []
    if skipped:
        notes.append(
            f"⏭️ Skipped {skipped} member(s) who are not on a team "
            "(no team role or roster) — visitors and staff-only accounts.")
    if not explicit:
        not_players = result.get("not_players") or []
        if not_players:
            names = ", ".join(f"`{name}`" for name in not_players[:4])
            notes.append(
                f"⚠️ {len(not_players)} existing alias(es) belong to members who "
                f"are not on a team: {names}"
                + (" …" if len(not_players) > 4 else "")
                + "\n`!alias prune` removes them and clears them from active war lists.")
    conflicts = result.get("conflicts") or []
    if conflicts:
        names = ", ".join(
            f"`{entry['display_name']}`" for entry in conflicts[:4])
        notes.append(
            f"⚠️ {len(conflicts)} member(s) skipped because their name is already "
            f"used by someone else: {names}"
            + (" …" if len(conflicts) > 4 else "")
            + "\nAdd those with `!alias add @user <name>`.")
    return notes


class AliasSyncConfirmView(discord.ui.View):
    """Preview-first alias import: nothing is written until Confirm is pressed."""

    def __init__(self, author_id, guild_id, player_ids, selected_label,
                 explicit, all_mode, skipped=0):
        super().__init__(timeout=180)
        self.author_id = author_id
        self.guild_id = guild_id
        self.player_ids = player_ids
        self.selected_label = selected_label
        self.explicit = explicit
        self.all_mode = all_mode
        self.skipped = skipped

    async def interaction_check(self, interaction):
        if getattr(interaction.user, "id", None) != self.author_id:
            await interaction.response.send_message(
                "Only the person who ran the command can confirm this import.",
                ephemeral=True)
            return False
        return True

    async def _finish(self, interaction, text):
        for child in self.children:
            child.disabled = True
        await interaction.response.edit_message(content=text, view=None)
        self.stop()

    @discord.ui.button(label="Confirm", emoji="✅",
                       style=discord.ButtonStyle.success)
    async def confirm(self, interaction, button):
        try:
            members = _guild_member_rows(interaction.guild)
            result = await asyncio.to_thread(
                sync_member_aliases, self.guild_id, members, self.player_ids)
        except Exception as e:
            return await self._finish(interaction, f"❌ Database error: {e}")
        created = result.get("created") or []
        if created:
            head = f"✅ Added {len(created)} alias(es){self.selected_label}."
        else:
            head = ("✅ No new aliases to import — the alias list changed since "
                    "the preview.")
        lines = [head] + _alias_sync_notes(result, self.explicit, self.skipped)
        if created:
            lines.append(
                "Rename any wrong in-game names with `!alias rename <old> <new>`.")
        await self._finish(interaction, "\n".join(lines))

    @discord.ui.button(label="Cancel", emoji="❌",
                       style=discord.ButtonStyle.secondary)
    async def cancel(self, interaction, button):
        await self._finish(
            interaction,
            "❌ Nothing was added — no aliases were imported from this sync.")

class Admin(commands.Cog):
    def __init__(self, bot):
        self.bot = bot

    @commands.command(name="alias")
    @commands.guild_only()
    async def alias_group(self, ctx, action: str = None, *, args: str = None):
        """Manage player aliases. Usage: !alias add @user Sam | !alias sync [@role|@user|all] | !alias remove Sam | !alias rename <old> <new> | !alias auto @user|<alias>|all | !alias list | !alias prune [@role|@user]"""
        if not await has_feature(ctx.author, "aliases"):
            return await ctx.send(feature_denied("aliases"))

        action = (action or "").lower()

        if action == "help":
            from cogs.help import build_topic

            return await ctx.send(embed=build_topic("alias", True))

        if action in ("list", "show"):
            try:
                res = await asyncio.to_thread(
                    lambda: supabase.table("aliases")
                    .select("alias_name, discord_id, managed_by")
                    .eq("guild_id", ctx.guild.id)
                    .order("alias_name")
                    .execute()
                )
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")

            if not res.data:
                return await ctx.send("ℹ️ No aliases configured for this server yet.")

            lines, departed = [], 0
            for row in res.data:
                member = (
                    ctx.guild.get_member(int(row["discord_id"]))
                    if row.get("discord_id") is not None else None
                )
                if member is None:
                    departed += 1
                    who = "⚠️ left the server"
                else:
                    who = member.display_name
                managed = str(row.get("managed_by") or "auto").strip().lower()
                marker = " · staff-managed" if managed == "staff" else ""
                lines.append(f"• `{row['alias_name']}` → {who}{marker}")
            text = "\n".join(lines)
            if departed:
                text += f"\n\n⚠️ {departed} alias(es) belong to members who left — `!alias prune` cleans them."
            embed = discord.Embed(
                title=f"🏷️ Aliases ({len(lines)})",
                description=text if len(text) <= 4000 else text[:3990] + "\n…",
                color=discord.Color.blurple(),
            )
            return await ctx.send(embed=embed)

        if action in ("sync", "import"):
            # The member cache has to be complete before importing, or a partial
            # cache quietly imports a partial roster. Chunking is cheap and
            # idempotent; a completed cache is reused.
            if not getattr(ctx.guild, "chunked", False):
                try:
                    await ctx.guild.chunk()
                except Exception as e:
                    return await ctx.send(f"❌ Could not load this server's members: {e}")
            members = [
                {
                    "discord_id": member.id,
                    "display_name": member.display_name,
                    "username": member.name,
                    "bot": member.bot,
                    "role_ids": [role.id for role in getattr(member, "roles", []) or []],
                }
                for member in ctx.guild.members
            ]
            # Targeted import: `!alias sync @Role @user` narrows the run to exactly
            # those members. The role/user mention is the staff's explicit statement
            # of who belongs, so it replaces (not combines with) the team-role
            # auto-scope below.
            anchor_roles = [
                role for role in getattr(ctx.message, "role_mentions", []) or []
            ]
            anchor_users = [
                user for user in getattr(ctx.message, "mentions", []) or []
                if not getattr(user, "bot", False)
            ]
            all_mode = (
                not anchor_roles and not anchor_users
                and (args or "").strip().lower() in ("all", "everyone")
            )
            explicit = bool(anchor_roles or anchor_users or all_mode)
            scope = None
            selected_label = ""
            if all_mode:
                # Deliberate legacy import: a server with no team setup can ask
                # for every member, knowing the visitor risk.
                player_ids = None
                selected_label = " for every server member"
            elif explicit:
                wanted_roles = {role.id for role in anchor_roles}
                everyone = any(
                    getattr(role, "is_default", False) or role.id == ctx.guild.id
                    for role in anchor_roles
                )
                wanted_users = {user.id for user in anchor_users}
                player_ids = {
                    member["discord_id"] for member in members
                    if member["discord_id"] in wanted_users
                    or everyone
                    or any(role_id in wanted_roles
                           for role_id in member["role_ids"])
                }
                targets = [role.mention for role in anchor_roles]
                targets += [user.mention for user in anchor_users]
                selected_label = f" for {' and '.join(targets)}" if targets else ""
                if not player_ids:
                    return await ctx.send(
                        f"ℹ️ No server members match{selected_label} — nothing to import.")
            else:
                try:
                    scope = await asyncio.to_thread(
                        get_team_member_scope, ctx.guild.id)
                except Exception as e:
                    return await ctx.send(f"❌ Database error: {e}")
                if scope is None:
                    return await ctx.send(
                        "❌ Could not read this server's teams, so I can't tell players "
                        "from visitors. Nothing was imported — try again in a moment.")
                if not (scope["role_ids"] or scope["roster_ids"]
                        or scope["captain_ids"]):
                    return await ctx.send(
                        "ℹ️ I can't tell players from visitors in this server — no team "
                        "role, roster or captain is configured, so importing every "
                        "member would sweep visitors in too.\n"
                        "Use `!alias sync @Role` (or `@user`) to import exactly who you "
                        "pick, or `!alias sync all` to import every member deliberately.\n"
                        "Set a team role in the dashboard's team setup to make plain "
                        "`!alias sync` safe.")
                player_ids = player_member_ids(
                    members, scope["role_ids"], scope["roster_ids"],
                    scope["captain_ids"])
                if not player_ids:
                    return await ctx.send(
                        "ℹ️ None of this server's members hold a configured team role or "
                        "sit on a roster, so nothing was imported. Check the team roles in "
                        "the dashboard's team setup.")
            skipped = 0
            if player_ids is not None and not explicit:
                skipped = sum(
                    1 for member in members
                    if not member["bot"] and int(member["discord_id"]) not in player_ids)
            try:
                result = await asyncio.to_thread(
                    sync_member_aliases, ctx.guild.id, members, player_ids, True)
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")
            created = result.get("created") or []
            conflicts = result.get("conflicts") or []
            # An explicit role/user selection is the staff's own scope: the
            # "not on a team" report belongs to the automatic team scope only.
            not_players = [] if explicit else (result.get("not_players") or [])
            if not created and not conflicts and not not_players and not skipped:
                if all_mode:
                    return await ctx.send(
                        "✅ Every member already has an alias — nothing to import.")
                if explicit:
                    return await ctx.send(
                        "✅ Nothing to import — everyone in that selection already "
                        "has an alias.")
                return await ctx.send(
                    "✅ Every member already has an alias — nothing to import.")
            notes = _alias_sync_notes(result, explicit, skipped)
            if not created:
                return await ctx.send("\n".join(notes))
            # Two-step import: list every pending alias first and write only after
            # the staff press Confirm, so a too-wide role scope is visible before
            # it lands in the alias table.
            preview = [
                f"🗂️ **{len(created)} new alias(es){selected_label}** — nothing saved yet.",
                _alias_preview_names(created),
            ]
            preview.extend(notes)
            preview.append(
                "Press ✅ **Confirm** to add them, or ❌ **Cancel** to leave the "
                "alias list unchanged.")
            view = AliasSyncConfirmView(
                author_id=ctx.author.id, guild_id=ctx.guild.id,
                player_ids=player_ids, selected_label=selected_label,
                explicit=explicit, all_mode=all_mode, skipped=skipped)
            return await ctx.send("\n".join(preview), view=view)

        if action in ("prune", "clean"):
            # An incomplete member cache would look like "everyone left" and
            # delete valid aliases: refuse instead.
            if not getattr(ctx.guild, "chunked", False):
                return await ctx.send(
                    "❌ This server's member list isn't loaded yet, so I can't tell "
                    "who left. Try `!alias prune` again in a moment.")
            present = {member.id for member in ctx.guild.members}
            member_rows = [
                {
                    "discord_id": member.id,
                    "role_ids": [role.id for role in getattr(member, "roles", []) or []],
                }
                for member in ctx.guild.members
            ]
            # Explicit cleanup: `!alias prune @Visitor` removes the aliases of
            # exactly those members. This is the safe way to drop aliases from an
            # old import when team scoping is not configured.
            anchor_roles = [
                role for role in getattr(ctx.message, "role_mentions", []) or []
            ]
            anchor_users = [
                user for user in getattr(ctx.message, "mentions", []) or []
                if not getattr(user, "bot", False)
            ]
            target_label = ""
            player_ids = None
            if anchor_roles or anchor_users:
                wanted_roles = {role.id for role in anchor_roles}
                everyone = any(
                    getattr(role, "is_default", False) or role.id == ctx.guild.id
                    for role in anchor_roles
                )
                wanted_users = {user.id for user in anchor_users}
                target_ids = {
                    row["discord_id"] for row in member_rows
                    if row["discord_id"] in wanted_users
                    or everyone
                    or any(role_id in wanted_roles
                           for role_id in row["role_ids"])
                }
                if not target_ids:
                    return await ctx.send(
                        "ℹ️ No server members match that mention — nothing to prune.")
                # prune removes aliases whose owner is not a player; here the
                # mentioned members ARE the ones being removed.
                player_ids = present - target_ids
                targets = [role.mention for role in anchor_roles]
                targets += [user.mention for user in anchor_users]
                target_label = f" for {' and '.join(targets)}"
            else:
                scope = None
                try:
                    scope = await asyncio.to_thread(
                        get_team_member_scope, ctx.guild.id)
                except Exception as e:
                    return await ctx.send(f"❌ Database error: {e}")
                if scope is None:
                    return await ctx.send(
                        "❌ Could not read this server's teams, so I can't tell players "
                        "from visitors. Nothing was removed — try again in a moment.")
                if scope["role_ids"] or scope["roster_ids"] or scope["captain_ids"]:
                    player_ids = player_member_ids(
                        member_rows, scope["role_ids"], scope["roster_ids"],
                        scope["captain_ids"])
                    if not player_ids:
                        return await ctx.send(
                            "⚠️ None of this server's members hold a configured team "
                            "role or sit on a roster, so I can't tell players from "
                            "visitors — nothing was removed. Use "
                            "`!alias prune @Role` to remove exactly that role's aliases.")

            async def _prune_now():
                try:
                    result = await asyncio.to_thread(
                        prune_departed_aliases, ctx.guild.id, present, player_ids)
                except Exception as e:
                    return await ctx.send(f"❌ Database error: {e}")
                removed = result.get("removed") or []
                departed = result.get("departed") or []
                not_players = result.get("not_players") or []
                if not removed:
                    if target_label:
                        return await ctx.send(f"✅ No aliases to remove{target_label}.")
                    return await ctx.send("✅ Every alias belongs to a current member — nothing to prune.")
                if target_label:
                    names = ", ".join(f"`{name}`" for name in removed[:20])
                    more = " …" if len(removed) > 20 else ""
                    lines = [f"🧹 Removed {len(removed)} alias(es){target_label}: {names}{more}"]
                else:
                    lines = [f"🧹 Removed {len(removed)} alias(es)."]
                    if departed:
                        names = ", ".join(f"`{name}`" for name in departed[:20])
                        more = " …" if len(departed) > 20 else ""
                        lines.append(f"• Left the server: {names}{more}")
                    if not_players:
                        names = ", ".join(f"`{name}`" for name in not_players[:20])
                        more = " …" if len(not_players) > 20 else ""
                        lines.append(f"• Not on a team (visitor/staff-only): {names}{more}")
                lines.append("They were also cleared from active war missing/excused lists.")
                return await ctx.send("\n".join(lines))

            if approvals.is_queue_bypass(ctx.author):
                return await _prune_now()

            # Staff/team leads (and Discord admins) cannot prune directly: queue
            # the exact alias rows for the owner. Nothing is deleted here.
            try:
                plan = await asyncio.to_thread(
                    prune_departed_aliases, ctx.guild.id, present, player_ids, True)
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")
            planned = [
                row for row in (plan.get("rows") or [])
                if row.get("discord_id") is not None and row.get("alias_name")
            ]
            if not planned:
                if target_label:
                    return await ctx.send(f"✅ No aliases to remove{target_label}.")
                return await ctx.send("✅ Every alias belongs to a current member — nothing to prune.")
            payload = {
                "action": "remove",
                "aliases": [
                    {"discord_id": str(row["discord_id"]),
                     "alias_name": str(row["alias_name"])}
                    for row in planned
                ],
            }
            summary = (f"Remove {len(payload['aliases'])} alias(es){target_label} "
                       "and clear them from active war lists.")
            return await approvals.queue_sensitive(
                ctx, "alias_bulk", payload, summary, _prune_now)
        if not action or not args:
            return await ctx.send(
                "Usage: `!alias add @user <alias>`, `!alias sync [@role|@user|all]`, `!alias remove <alias>`, `!alias rename <old> <new>`, `!alias auto @user|<alias>|all`, `!alias list` or `!alias prune [@role|@user]`"
            )

        if action == "add":
            if not ctx.message.mentions:
                return await ctx.send("❌ You must mention the user. Usage: `!alias add @user <alias>`")
            
            member = ctx.message.mentions[0]
            alias_name = _alias_words(
                args.replace(member.mention, "").replace(f"<@!{member.id}>", "")
            )
            
            if not alias_name:
                return await ctx.send("❌ Please provide an alias name.")

            # Adding a name that already belongs to someone else would move that
            # alias to this mention (same row, new discord_id) and silently drop
            # the other player from every war list. Make staff rename/remove the
            # old alias instead.
            try:
                taken = await asyncio.to_thread(
                    lambda: supabase.table("aliases")
                    .select("discord_id")
                    .eq("guild_id", ctx.guild.id)
                    .eq("alias_name", alias_name)
                    .limit(1)
                    .execute()
                )
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")
            if taken.data:
                owner_id = taken.data[0].get("discord_id")
                if owner_id is not None and int(owner_id) != member.id:
                    return await ctx.send(
                        f"❌ `{alias_name}` is already the alias of <@{int(owner_id)}>. "
                        "Ask them to change it, or use `!alias rename` on the old "
                        "alias instead of adding a duplicate.")

            try:
                # aliases.discord_id is a foreign key into users, so the parent
                # row has to exist before the alias can be inserted.
                await asyncio.to_thread(ensure_user, member.id)
                await asyncio.to_thread(
                    lambda: supabase.table("aliases").upsert(
                        {
                            "guild_id": ctx.guild.id,
                            "discord_id": member.id,
                            "alias_name": alias_name,
                            "managed_by": "staff",
                        },
                        on_conflict="guild_id,alias_name"
                    ).execute()
                )
                await ctx.send(f"✅ Mapped alias `{alias_name}` to **{member.display_name}**.")
            except Exception as e:
                await ctx.send(f"❌ Database error: {e}")

        elif action == "remove":
            alias_name = _alias_words(args)
            try:
                res = await asyncio.to_thread(
                    lambda: supabase.table("aliases").delete()
                    .eq("guild_id", ctx.guild.id)
                    .eq("alias_name", alias_name)
                    .execute()
                )
                if not res.data:
                    return await ctx.send(f"❌ No alias named `{alias_name}` in this server.")
                await ctx.send(f"✅ Removed alias `{alias_name}`.")
            except Exception as e:
                await ctx.send(f"❌ Database error: {e}")

        elif action == "auto":
            selector = _alias_words(args)
            mention_ids = {
                int(member.id) for member in getattr(ctx.message, "mentions", []) or []
            }
            if not mention_ids and not selector:
                return await ctx.send(
                    "Usage: `!alias auto @user|<alias>|all` — hand aliases back "
                    "to automatic renaming."
                )

            try:
                res = await asyncio.to_thread(
                    lambda: supabase.table("aliases")
                    .select("alias_name, discord_id, managed_by")
                    .eq("guild_id", ctx.guild.id)
                    .order("alias_name")
                    .execute()
                )
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")

            rows = res.data or []
            if not rows:
                return await ctx.send("ℹ️ No aliases configured for this server yet.")

            if mention_ids:
                targets = [
                    row for row in rows
                    if row.get("discord_id") is not None
                    and int(row["discord_id"]) in mention_ids
                ]
                if not targets:
                    return await ctx.send("❌ No aliases are mapped to that member.")
            elif selector == "all":
                targets = list(rows)
            else:
                targets = [
                    row for row in rows
                    if (row.get("alias_name") or "").strip().lower() == selector
                ]
                if not targets:
                    return await ctx.send(
                        f"❌ No alias named `{selector}` in this server.")

            # Renaming uses the member's current Discord name, so the cache must
            # be complete before planning (same guard as the sync import).
            if not getattr(ctx.guild, "chunked", False):
                try:
                    await ctx.guild.chunk()
                except Exception as e:
                    return await ctx.send(
                        f"❌ Could not load this server's members: {e}")

            target_names = [row["alias_name"] for row in targets]
            try:
                await asyncio.to_thread(
                    lambda: supabase.table("aliases")
                    .update({"managed_by": "auto"})
                    .eq("guild_id", ctx.guild.id)
                    .in_("alias_name", target_names)
                    .execute()
                )
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")

            # Only the selected rows are handed to the planner as live rows; every
            # other alias is passed name-only so its current name stays occupied.
            target_set = set(target_names)
            target_ids = {
                int(row["discord_id"]) for row in targets
                if row.get("discord_id") is not None
            }
            existing = []
            for row in rows:
                if row["alias_name"] in target_set:
                    existing.append({
                        "alias_name": row["alias_name"],
                        "discord_id": row.get("discord_id"),
                        "managed_by": "auto",
                    })
                else:
                    existing.append({"alias_name": row["alias_name"]})
            plan = plan_alias_renames(
                existing, _guild_member_rows(ctx.guild), target_ids)
            renames = plan.get("rename") or []
            conflicts = plan.get("conflicts") or []

            applied = []
            if renames:
                try:
                    applied = await asyncio.to_thread(
                        apply_alias_renames, ctx.guild.id, renames) or []
                except Exception as e:
                    return await ctx.send(f"❌ Database error: {e}")

            lines = [
                f"♻️ Returned {len(targets)} alias(es) to automatic management."
            ]
            if applied:
                shown = ", ".join(
                    f"`{entry['old']}` → `{entry['new']}`"
                    for entry in applied[:10]
                )
                if len(applied) > 10:
                    shown += " …"
                lines.append(f"Renamed {len(applied)} alias(es): {shown}.")
            elif renames:
                lines.append(
                    f"Renamed 0 alias(es) — {len(renames)} planned rename(s) "
                    "could not be saved; check the bot log and try again.")
            else:
                lines.append("Renamed 0 alias(es) — names already match Discord.")
            if conflicts:
                lines.append(
                    f"⚠️ {len(conflicts)} conflict(s): the Discord name is already "
                    "taken, so those kept their old alias. Use `!alias rename` "
                    "to settle them.")
            else:
                lines.append("0 conflicts.")
            await ctx.send("\n".join(lines))

        elif action == "rename":
            # shlex keeps quoted aliases with spaces working; the plain
            # two-token form `!alias rename old new` is unchanged.
            try:
                parts = shlex.split(args)
            except ValueError as e:
                return await ctx.send(
                    f"❌ Could not read the alias names ({e}). "
                    "Usage: `!alias rename <old> <new>`"
                )
            if len(parts) != 2:
                return await ctx.send("Usage: `!alias rename <old> <new>`")
            try:
                error = await asyncio.to_thread(
                    rename_alias, ctx.guild.id, parts[0], parts[1]
                )
            except Exception as e:
                return await ctx.send(f"❌ Database error: {e}")
            if error:
                return await ctx.send(error)
            old_name, new_name = parts[0].strip().lower(), parts[1].strip().lower()
            await ctx.send(
                f"✅ Renamed `{old_name}` to `{new_name}` — current war counts and lists moved too."
            )
        else:
            await ctx.send(
                "Usage: `!alias add @user <alias>`, `!alias sync [@role|@user|all]`, `!alias remove <alias>`, `!alias rename <old> <new>`, `!alias auto @user|<alias>|all`, `!alias list` or `!alias prune [@role|@user]`"
            )

    @commands.command(name="ids")
    @commands.guild_only()
    async def ids_command(self, ctx, *, query: str = None):
        """Staff: show IDs. Usage: !ids | !ids roles | !ids members [search] | !ids @user"""
        if not await is_staff_member(ctx.author):
            return await ctx.send("❌ Staff only.")

        q = (query or "").strip()
        if q.lower() == "help":
            from cogs.help import build_topic

            return await ctx.send(embed=build_topic("ids", True))
        guild = ctx.guild

        # !ids @user — fenced content so mobile users can long-press and copy.
        if ctx.message.mentions:
            m = ctx.message.mentions[0]
            roles = ", ".join(f"{r.name} ({r.id})" for r in reversed(m.roles) if r != guild.default_role) or "None"
            prefix = f"🪪 {m.display_name}\n```\nUser ID: {m.id}\nRoles: "
            suffix = "\n```"
            room = MAX_MESSAGE_LENGTH - len(prefix) - len(suffix)
            if room > 0 and len(roles) > room:
                roles = roles[:max(room - 1, 0)] + "…"
            return await ctx.send(f"{prefix}{roles}{suffix}")

        # !ids roles
        if q.lower() == "roles":
            lines = [f"{r.name} — {r.id}" for r in reversed(guild.roles) if r != guild.default_role]
            return await self._send_pages(ctx, "🎭 Role IDs", lines)

        # !ids members [search]
        if q.lower().startswith("members"):
            search = q[7:].strip().lower()
            members = [m for m in guild.members if not m.bot and (not search or search in m.display_name.lower() or search in m.name.lower())]
            members.sort(key=lambda m: m.display_name.lower())
            lines = [f"{m.display_name} — {m.id}" for m in members]
            return await self._send_pages(ctx, f"👥 Member IDs ({len(lines)})", lines)

        # !ids  (overview)
        lines = [
            f"Server: {guild.id}",
            f"This channel: {ctx.channel.id}",
            f"You: {ctx.author.id}",
            f"Cached members: {len(guild.members)} / {guild.member_count}",
        ]
        return await ctx.send(
            "🪪 IDs\n```\n" + "\n".join(lines) + "\n```\n"
            "Try: !ids roles | !ids members <name> | !ids @user"
        )

    @commands.command(name="roles")
    @commands.guild_only()
    async def roles_command(self, ctx, *, query: str = None):
        """Staff: list roles with IDs/member counts, or the members holding one role."""
        if not await is_staff_member(ctx.author):
            return await ctx.send("❌ Staff only.")

        guild = ctx.guild
        if (query or "").strip().lower() == "help":
            from cogs.help import build_topic

            return await ctx.send(embed=build_topic("roles", True))
        roles = [r for r in reversed(guild.roles) if r != guild.default_role]
        if not roles:
            return await ctx.send("ℹ️ This server has no roles yet.")

        role = None
        if ctx.message.role_mentions:
            role = ctx.message.role_mentions[0]
        else:
            q = (query or "").strip().lower()
            if q:
                matches = [r for r in roles if r.name.lower() == q]
                if not matches:
                    matches = [r for r in roles if q in r.name.lower()]
                if not matches:
                    return await ctx.send(f"❌ No role matching `{query.strip()}`.")
                if len(matches) > 1 and matches[0].name.lower() != q:
                    names = ", ".join(f"`{r.name}`" for r in matches[:10])
                    return await ctx.send(f"❌ Several roles match: {names}. Use the exact name or @mention the role.")
                role = matches[0]

        if role is not None:
            members = [m for m in guild.members if not m.bot and self._holds_role(m, role)]
            members.sort(key=lambda m: m.display_name.lower())
            lines = [f"{m.display_name} — `{m.id}`" for m in members]
            return await self._send_pages(ctx, f"🎭 Members with {role.name}", lines,
                                          hint="Use `!roles` to see every role.")

        lines = []
        for r in roles:
            count = sum(1 for m in guild.members if self._holds_role(m, r))
            lines.append(f"{r.name} — {r.id} — {count} member{'s' if count != 1 else ''}")
        await self._send_pages(ctx, "🎭 Role IDs", lines,
                               hint="Use `!roles <name>` to see one role's members.")

    @staticmethod
    def _holds_role(member, role):
        return any(getattr(r, "id", None) == role.id for r in getattr(member, "roles", []))

    async def _send_pages(self, ctx, title, lines, hint=None):
        if not lines:
            return await ctx.send("Nothing found.")
        messages, truncated = _fenced_pages(title, lines, hint)
        for message in messages:
            await ctx.send(message)
        if truncated:
            await ctx.send(f"…list truncated. {hint or 'Use a narrower search.'}")

async def setup(bot):
    await bot.add_cog(Admin(bot))
