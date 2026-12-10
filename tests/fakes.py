"""Offline fakes for the Discord bot tests.

Two fakes are provided:

* ``FakeDB`` — an in-memory stand-in for the Supabase (PostgREST) client used by
  ``bot/database.py``.  It implements the small chainable surface the bot uses
  (``select/insert/update/upsert/delete`` + ``eq/order/limit/execute``) and
  enforces the ``aliases``/``warnings`` -> ``users`` foreign keys so FK bugs
  actually fail the test suite instead of silently passing.
* ``FakeCtx`` and friends — the tiny piece of discord.py the command handlers
  touch (guild, channel, member, message, send/reply).
"""

import asyncio
import itertools

_next_message_id = itertools.count(1)


# --------------------------------------------------------------------------- DB


class _Resp:
    def __init__(self, data):
        self.data = data


def _matches(row, filters, in_filters=(), neq_filters=(), range_filters=()):
    if not all(str(row.get(col)) == str(val) for col, val in filters):
        return False
    if not all(str(row.get(col)) != str(val) for col, val in neq_filters):
        return False
    for col, op, val in range_filters:
        value = row.get(col)
        if value is None:
            return False
        if op == ">=" and not str(value) >= str(val):
            return False
        if op == "<=" and not str(value) <= str(val):
            return False
    return all(str(row.get(col)) in {str(v) for v in vals} for col, vals in in_filters)


class FakeDB:
    TABLES = (
        "guilds", "users", "aliases", "warnings", "war_settings", "wars",
        "maze_events", "maze_schedules", "maze_settings", "maze_pings",
        "player_ping_settings", "teams", "team_captains", "team_players", "war_logs",
        "war_pings", "guild_staff", "pending_changes",
    )

    def __init__(self):
        self.tables = {}
        self.calls = []
        self.reset()

    def reset(self):
        self.tables = {name: [] for name in self.TABLES}
        self.calls = []
        self._fail_select = []

    def table(self, name):
        self.tables.setdefault(name, [])
        return _Query(self, name)

    # helpers for tests -----------------------------------------------------
    def rows(self, name):
        return self.tables.setdefault(name, [])

    def seed(self, name, *rows):
        self.rows(name).extend(dict(r) for r in rows)

    def one(self, table, **filters):
        for row in self.rows(table):
            if all(row.get(k) == v for k, v in filters.items()):
                return row
        return None

    def ops(self, name):
        return [op for (tbl, op, _payload) in self.calls if tbl == name]

    def fail_select(self, table, contains, message="select failed"):
        """Make the next selects of `table` containing `contains` raise.

        Stands in for a PostgREST error (e.g. 42703 "column does not exist")
        without adding an impossible column to the in-memory table.
        """
        self._fail_select.append((table, contains, message))


class _Query:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self.op = "select"
        self.payload = None
        self.on_conflict = None
        self.ignore_duplicates = False
        self.filters = []
        self._in_filters = []
        self._neq_filters = []
        self._range_filters = []
        self._order = None
        self._desc = False
        self._limit = None
        self.cols = "*"

    def select(self, cols="*"):
        self.op = "select"
        self.cols = cols
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = dict(payload)
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = dict(payload)
        return self

    def upsert(self, payload, on_conflict=None, ignore_duplicates=False):
        self.op = "upsert"
        self.payload = list(payload) if isinstance(payload, list) else dict(payload)
        self.on_conflict = on_conflict
        self.ignore_duplicates = ignore_duplicates
        return self

    def delete(self):
        self.op = "delete"
        return self

    def eq(self, col, val):
        self.filters.append((col, val))
        return self

    def in_(self, col, values):
        self._in_filters.append((col, list(values)))
        return self

    def neq(self, col, val):
        self._neq_filters.append((col, val))
        return self

    def gte(self, col, val):
        self._range_filters.append((col, ">=", val))
        return self

    def lte(self, col, val):
        self._range_filters.append((col, "<=", val))
        return self

    def order(self, col, desc=False):
        self._order = col
        self._desc = desc
        return self

    def limit(self, n):
        self._limit = n
        return self

    # ------------------------------------------------------------------
    def _check_fk(self, row):
        fks = (
            ("aliases", "discord_id", "users", "discord_id"),
            ("warnings", "discord_id", "users", "discord_id"),
            ("team_captains", "team_id", "teams", "id"),
            ("team_captains", "discord_id", "users", "discord_id"),
        )
        for table, col, parent, parent_col in fks:
            if self.name == table and row.get(col) is not None:
                known = any(
                    str(r.get(parent_col)) == str(row[col])
                    for r in self.db.rows(parent)
                )
                if not known:
                    raise RuntimeError(
                        f'FK violation: {table}.{col}={row[col]} missing in {parent}'
                    )

    def _generated_id(self, row, rows):
        # pending_changes uses a database identity column; tests need real ids.
        if self.name == "pending_changes" and row.get("id") is None:
            row["id"] = max((int(existing.get("id") or 0)
                             for existing in rows), default=0) + 1
        return row

    def _upsert_one(self, rows, payload):
        conflict = [c.strip() for c in (self.on_conflict or "").split(",") if c.strip()]
        existing = None
        if conflict and all(c in payload for c in conflict):
            for row in rows:
                if all(str(row.get(c)) == str(payload.get(c)) for c in conflict):
                    existing = row
                    break
        if existing is not None:
            if self.ignore_duplicates:
                return _Resp([])
            existing.update(payload)
            return _Resp([dict(existing)])
        self._check_fk(payload)
        rows.append(dict(payload))
        return _Resp([dict(payload)])

    def execute(self):
        rows = self.db.rows(self.name)
        self.db.calls.append((self.name, self.op, self.payload))
        matched = [
            r for r in rows
            if _matches(r, self.filters, self._in_filters,
                        self._neq_filters, self._range_filters)
        ]

        if self.op == "select":
            for table, contains, message in self.db._fail_select:
                if table == self.name and contains in (self.cols or ""):
                    raise RuntimeError(message)
            res = matched
            if self._order:
                res = sorted(res, key=lambda r: r.get(self._order) is None)
                res = sorted(res, key=lambda r: r.get(self._order) or 0)
            if self._desc:
                res = list(reversed(res))
            if self._limit is not None:
                res = res[: self._limit]
            if self.cols and self.cols.strip() != "*":
                keys = [c.strip() for c in self.cols.split(",") if c.strip()]
                return _Resp([{k: r.get(k) for k in keys} for r in res])
            return _Resp([dict(r) for r in res])

        if self.op == "insert":
            if isinstance(self.payload, list):
                out = []
                for item in self.payload:
                    self._check_fk(item)
                    row = self._generated_id(dict(item), rows)
                    rows.append(row)
                    out.append(dict(row))
                return _Resp(out)
            self._check_fk(self.payload)
            row = self._generated_id(dict(self.payload), rows)
            rows.append(row)
            return _Resp([dict(row)])

        if self.op == "update":
            for row in matched:
                row.update(self.payload)
            return _Resp([dict(r) for r in matched])

        if self.op == "upsert":
            if isinstance(self.payload, list):
                out = []
                for item in self.payload:
                    out.extend(self._upsert_one(rows, dict(item)).data)
                return _Resp(out)
            return self._upsert_one(rows, dict(self.payload))

        if self.op == "delete":
            for row in list(matched):
                rows.remove(row)
            return _Resp([dict(r) for r in matched])

        raise AssertionError(f"unsupported op {self.op}")


# ----------------------------------------------------------------------- Discord


class FakePerms:
    def __init__(self, administrator=False, manage_guild=False, mention_everyone=True):
        self.administrator = administrator
        self.manage_guild = manage_guild
        self.mention_everyone = mention_everyone


class FakeRole:
    def __init__(self, role_id, name="role"):
        self.id = role_id
        self.name = name
        self.mention = f"<@&{role_id}>"


class FakeMember:
    def __init__(self, member_id=1, display_name="Tester", name=None, administrator=True,
                 guild=None, mention_everyone=True):
        self.id = member_id
        self.display_name = display_name
        self.name = name or display_name.lower()
        self.mention = f"<@{member_id}>"
        self.guild = guild
        self.roles = []
        self.bot = False
        self.dms = []
        self.guild_permissions = FakePerms(administrator, administrator, mention_everyone)

    async def send(self, content=None, embed=None, **kwargs):
        self.dms.append((content, embed))
        return None

    def set_guild(self, guild):
        self.guild = guild
        return self


class FakeMessage:
    def __init__(self, content="", author=None, mentions=None, attachments=None,
                 guild=None, channel=None, message_id=None, embed=None,
                 role_mentions=None):
        self.id = message_id if message_id is not None else next(_next_message_id)
        self.content = content
        self.author = author
        self.mentions = mentions or []
        self.role_mentions = role_mentions or []
        self.attachments = attachments or []
        self.guild = guild
        self.channel = channel
        self.embed = embed
        self.replies = []
        self.reply_kwargs = []
        self.edited = []
        self.reactions = []
        self.deleted = False

    async def edit(self, content=None, embed=None, **kwargs):
        if content is not None:
            self.content = content
        if embed is not None:
            self.embed = embed
        self.edited.append((content, embed))
        return self

    async def reply(self, content=None, **kwargs):
        self.replies.append(content)
        self.reply_kwargs.append(kwargs)
        if self.channel:
            self.channel.messages.append((content, kwargs.get("embed")))
        sent = FakeMessage(content=content, guild=self.guild, channel=self.channel)
        sent.view = kwargs.get("view")
        return sent

    async def delete(self):
        self.deleted = True

    async def add_reaction(self, emoji):
        self.reactions.append(str(emoji))
        return None


class FakeChannel:
    def __init__(self, channel_id=10, guild=None, mention_everyone=True, name="war-channel"):
        self.id = channel_id
        self.guild = guild
        self.name = name
        self.mention = f"<#{channel_id}>"
        self.messages = []
        self.sent_messages = []
        self.sent_kwargs = []
        self._mention_everyone = mention_everyone

    async def send(self, content=None, embed=None, **kwargs):
        message = FakeMessage(content=content, guild=self.guild, channel=self, embed=embed)
        self.messages.append((content, embed))
        self.sent_messages.append(message)
        self.sent_kwargs.append(kwargs)
        return message

    async def fetch_message(self, message_id):
        for message in self.sent_messages:
            if message.id == int(message_id):
                return message
        raise Exception(f"message {message_id} not found")

    def permissions_for(self, member):
        if member is None:
            raise TypeError("permissions_for() received None member")
        return FakePerms(mention_everyone=self._mention_everyone)

    def last_text(self):
        for content, embed in reversed(self.messages):
            if content:
                return content
        return ""

    def texts(self):
        return [content for content, _embed in self.messages if content]


class FakeGuild:
    def __init__(self, guild_id=100, me=None):
        self.id = guild_id
        self.name = "Test Guild"
        self.me = me
        # Keep the owner id distinct from the default test author (id 1), so a
        # plain member is not silently owner-level in permission tests.
        self.owner = FakeMember(77, "Owner", administrator=True, guild=self)
        self.icon = None
        self.members = []
        self.text_channels = []
        self.system_channel = None
        self.member_count = 1
        self.roles = []
        self.chunked = True  # member cache complete, like a chunked real guild
        self.default_role = FakeRole(0, "@everyone")
        self._channels = {}

    @property
    def owner_id(self):
        return self.owner.id if self.owner is not None else None

    def add_channel(self, channel):
        self._channels[channel.id] = channel
        self.text_channels.append(channel)
        channel.guild = self
        return channel

    def get_channel(self, channel_id):
        return self._channels.get(channel_id)

    def get_role(self, role_id):
        for role in self.roles:
            if role.id == role_id:
                return role
        return None

    def get_member(self, member_id):
        for member in self.members:
            if member.id == member_id:
                return member
        return None

    def get_member_named(self, name):
        for member in self.members:
            if member.name.lower() == str(name).lower() or member.display_name.lower() == str(name).lower():
                return member
        return None

    async def chunk(self):
        # Real Discord fills the member cache here; the fake is always complete.
        self.chunked = True
        return None

    async def query_members(self, query=None, limit=5):
        query = (query or "").lower()
        return [m for m in self.members if query in m.name.lower()][:limit]


class FakeBot:
    def __init__(self):
        self.user = FakeMember(999, "Bot", administrator=False)
        self.guilds = []
        self.views = []

    def add_view(self, view, message_id=None):
        self.views.append(view)

    def get_guild(self, guild_id):
        for guild in self.guilds:
            if guild.id == guild_id:
                return guild
        return None

    def get_channel(self, channel_id):
        for guild in self.guilds:
            channel = guild.get_channel(channel_id)
            if channel:
                return channel
        return None

    def get_user(self, user_id):
        for guild in self.guilds:
            member = guild.get_member(user_id)
            if member:
                return member
        return None

    async def fetch_user(self, user_id):
        return self.get_user(user_id)

    async def wait_until_ready(self):
        return None


class FakeCtx:
    def __init__(self, guild=None, channel=None, author=None, message=None, bot=None, dm=False):
        self.dm = dm
        if dm:
            # A direct message has no guild: that is what the bot's DM gate checks.
            self.guild = None
            self.channel = channel or FakeChannel(channel_id=0, guild=None, name="DM")
            self.bot = bot or FakeBot()
            self.author = author or FakeMember()
            self.message = message or FakeMessage(
                author=self.author, guild=None, channel=self.channel
            )
        else:
            self.guild = guild or FakeGuild()
            self.channel = channel or FakeChannel(guild=self.guild)
            self.bot = bot or FakeBot()
            self.author = author or FakeMember(guild=self.guild)
            self.message = message or FakeMessage(
                author=self.author, guild=self.guild, channel=self.channel
            )
        self.sent = []
        self.sent_kwargs = []
        self.command = None

    async def send(self, content=None, embed=None, **kwargs):
        self.sent.append((content, embed))
        self.channel.messages.append((content, embed))
        self.sent_kwargs.append(kwargs)
        message = FakeMessage(content=content, guild=self.guild, channel=self.channel)
        message.view = kwargs.get("view")
        return message

    @property
    def texts(self):
        return [c for c, _e in self.sent if c]


def make_ctx(guild_id=100, channel_id=10, author_id=1, display_name="Tester",
             administrator=True):
    bot = FakeBot()
    guild = FakeGuild(guild_id, me=FakeMember(999, "Bot", administrator=False))
    bot.guilds.append(guild)
    channel = guild.add_channel(FakeChannel(channel_id, guild=guild))
    author = FakeMember(author_id, display_name, administrator=administrator, guild=guild)
    guild.members.append(author)
    return FakeCtx(guild=guild, channel=channel, author=author, bot=bot)


class FakeInteractionResponse:
    def __init__(self):
        self.messages = []
        self.ephemeral = []
        self.modals = []
        self.kwargs = []
        self.deferred = False

    async def send_message(self, content=None, embed=None, ephemeral=False, **kwargs):
        self.messages.append((content, embed))
        self.ephemeral.append(ephemeral)
        self.kwargs.append(dict(ephemeral=ephemeral, **kwargs))

    async def send_modal(self, modal):
        self.modals.append(modal)

    async def edit_message(self, content=None, embed=None, view=None, **kwargs):
        self.messages.append((content, embed))
        self.kwargs.append(dict(view=view, **kwargs))

    @property
    def texts(self):
        return [content for content, _embed in self.messages if content]

    async def defer(self, ephemeral=False, thinking=False):
        self.deferred = True

    def is_done(self):
        return self.deferred


class FakeFollowup:
    """Mirror of ``Interaction.followup`` for a handler that answered late."""

    def __init__(self, interaction):
        self._interaction = interaction

    async def send(self, content=None, embed=None, ephemeral=False, **kwargs):
        response = self._interaction.response
        response.messages.append((content, embed))
        response.ephemeral.append(ephemeral)
        response.kwargs.append(dict(ephemeral=ephemeral, **kwargs))


class FakeInteraction:
    """The slice of ``discord.Interaction`` a button handler touches."""

    def __init__(self, user=None, guild=None, channel=None, channel_id=None):
        self.user = user or FakeMember(1, "Tester", guild=guild)
        self.guild = guild
        self.channel = channel
        self.channel_id = channel_id if channel_id is not None else getattr(channel, "id", None)
        self.response = FakeInteractionResponse()
        self.followup = FakeFollowup(self)

    async def edit_original_response(self, content=None, embed=None, **kwargs):
        self.response.messages.append((content, embed))
        self.response.ephemeral.append(True)
        self.response.kwargs.append(dict(ephemeral=True, **kwargs))

    @property
    def texts(self):
        return [content for content, _embed in self.response.messages]


class FakeReactionPayload:
    def __init__(self, guild_id=100, channel_id=10, message_id=1, user_id=1, emoji="❌"):
        self.guild_id = guild_id
        self.channel_id = channel_id
        self.message_id = message_id
        self.user_id = user_id
        self.emoji = emoji


def call(command, instance, *args, **kwargs):
    """Invoke a discord.py Command object's underlying callback directly."""
    return command.callback(instance, *args, **kwargs)


def run(coro):
    return asyncio.run(coro)


class FakeAttachment:
    def __init__(self, filename, data):
        if isinstance(data, str):
            data = data.encode("utf-8")
        self.filename = filename
        self.size = len(data)
        self._data = data
        self.content_type = "text/csv" if filename.endswith(".csv") else "application/octet-stream"

    async def read(self):
        return self._data
