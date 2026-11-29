"""Local-only domain schema and synthetic seed shared by both database commands."""

from __future__ import annotations

import copy
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CONNECT_TIMEOUT_MS = 5_000
SEED_SOURCE = "179fc-local-domain-v1"
MEMBER_SOURCE = "frontend/src/mocks/members.js:members"
ACCOUNT_ROLES = ("club_admin", "member")
# Explicit IDs survive display-name changes and include teams with no members.
TEAM_CATALOG = (
    ("first-team", "First Team"),
    ("management", "Management"),
    ("media", "Media"),
    ("womens-team", "Women’s Team"),
    ("academy", "Academy"),
    ("partnerships", "Partnerships"),
    ("community", "Community"),
    ("medical", "Medical"),
)


class SeedError(Exception):
    """A safe diagnostic that must not include a URI or document contents."""


def validate_local_target(uri: str, database_name: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_-]+_local", database_name) or len(database_name) > 63:
        raise SeedError("DATABASE_NAME must be a valid name ending in _local.")
    try:
        parsed = urlsplit(uri)
        valid = (
            parsed.scheme == "mongodb"
            and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
            and "," not in parsed.netloc
            and not parsed.query
            and not parsed.fragment
            and parsed.path in {"", "/", f"/{database_name}"}
            and (parsed.port is None or 0 < parsed.port <= 65535)
        )
    except ValueError:
        valid = False
    if not valid:
        raise SeedError("Use one mongodb:// loopback host, without URI options or fragments.")


def load_local_environment() -> None:
    environment_file = PROJECT_ROOT / "backend" / ".env"
    if not environment_file.exists():
        return
    for line in environment_file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = (part.strip() for part in line.split("=", 1))
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        if name:
            os.environ.setdefault(name, value)


def load_members() -> list[dict]:
    try:
        import quickjs
    except ImportError as error:
        raise SeedError("Install dependencies: python -m pip install pymongo quickjs.") from error
    code = (PROJECT_ROOT / "frontend/src/mocks/members.js").read_text(encoding="utf-8")
    code = re.sub(r"^export\s+const\s+", "const ", code, flags=re.MULTILINE)
    try:
        return json.loads(quickjs.Context().eval(code + "\nJSON.stringify(members);"))
    except Exception as error:
        raise SeedError("Cannot load the synthetic member export.") from error


def build_dataset(members: list[dict] | None = None) -> dict[str, list[dict]]:
    members = copy.deepcopy(load_members() if members is None else members)
    if not isinstance(members, list) or any(not isinstance(member, dict) for member in members):
        raise SeedError("The synthetic member export must be a list of objects.")
    team_ids = {name: stable_id for stable_id, name in TEAM_CATALOG}
    teams = [{"id": stable_id, "name": name, "_localSeed": {"source": SEED_SOURCE}}
             for stable_id, name in TEAM_CATALOG]
    accounts = []
    for member in members:
        if member.get("team") not in team_ids:
            raise SeedError("A synthetic member references an unknown team.")
        member["teamId"] = team_ids[member["team"]]
        member["mockId"] = member.get("id")
        member["_mockImport"] = {"source": MEMBER_SOURCE}
        accounts.append({
            "id": f"account-{member.get('id', '')}",
            "memberId": member.get("id"),
            # Explicit synthetic account assignment, never inferred from job title.
            "role": "club_admin" if member.get("id") == "tuan-kiet" else "member",
            "_localSeed": {"source": SEED_SOURCE},
        })
    dataset = {"teams": teams, "members": members, "accounts": accounts}
    validate_dataset(dataset)
    return dataset


def validate_dataset(dataset: dict[str, list[dict]]) -> None:
    """Check the entire desired graph before connecting or writing anything."""
    for collection, required in {
        "teams": ("id", "name"),
        "members": ("id", "name", "role", "team", "teamId", "mockId"),
        "accounts": ("id", "memberId", "role"),
    }.items():
        documents = dataset.get(collection)
        if not isinstance(documents, list):
            raise SeedError("The seed must provide teams, members and accounts.")
        ids = []
        for document in documents:
            if not isinstance(document, dict) or any(
                not isinstance(document.get(field), str) or not document[field].strip()
                for field in required
            ):
                raise SeedError(f"Invalid required fields in {collection}.")
            if not is_owned(collection, document):
                raise SeedError(f"Invalid seed ownership in {collection}.")
            ids.append(document["id"])
        if len(ids) != len(set(ids)):
            raise SeedError(f"Duplicate stable ID in {collection}.")
    teams = {team["id"]: team for team in dataset["teams"]}
    member_ids = {member["id"] for member in dataset["members"]}
    for member in dataset["members"]:
        team = teams.get(member["teamId"])
        if team is None or team["name"] != member["team"] or member["mockId"] != member["id"]:
            raise SeedError("Invalid member team reference or stable mock ID.")
    linked_members = []
    for account in dataset["accounts"]:
        if account["role"] not in ACCOUNT_ROLES or account["memberId"] not in member_ids:
            raise SeedError("Invalid account role or member reference.")
        linked_members.append(account["memberId"])
    if len(linked_members) != len(set(linked_members)):
        raise SeedError("Only one synthetic account per member is allowed.")


def owner_filter(collection: str) -> dict:
    return ({"_mockImport.source": MEMBER_SOURCE} if collection == "members"
            else {"_localSeed.source": SEED_SOURCE})


def is_owned(collection: str, document: dict) -> bool:
    key, expected = next(iter(owner_filter(collection).items()))
    marker, field = key.split(".")
    value = document.get(marker)
    return isinstance(value, dict) and value.get(field) == expected


def schema_for(collection: str) -> dict:
    fields = {
        "teams": ("id", "name"),
        "members": ("id", "name", "role", "team", "teamId"),
        "accounts": ("id", "memberId", "role"),
    }[collection]
    properties = {field: {"bsonType": "string", "minLength": 1} for field in fields}
    if collection == "accounts":
        properties["role"]["enum"] = list(ACCOUNT_ROLES)
    return {"$jsonSchema": {"bsonType": "object", "required": list(fields),
                            "properties": properties}}


def preflight_database(database, dataset: dict[str, list[dict]]) -> None:
    """Detect stable-ID/ownership collisions across all collections before DDL/writes."""
    for name, documents in dataset.items():
        collection = database[name]
        for document in documents:
            matches = [{"id": document["id"]}]
            if name == "members":
                matches.append({"mockId": document["mockId"], **owner_filter(name)})
            if name == "accounts":
                matches.append({"memberId": document["memberId"]})
            existing = list(collection.find({"$or": matches}))
            if len(existing) > 1 or any(
                not is_owned(name, record) or record.get("id") != document["id"]
                for record in existing
            ):
                raise SeedError(f"Stable ID or ownership conflict in {name}; no seed writes performed.")


def apply_dataset(database, dataset: dict[str, list[dict]]) -> dict[str, int]:
    validate_dataset(dataset)
    preflight_database(database, dataset)
    collections = database.list_collection_names()
    for name in dataset:
        options = {"validator": schema_for(name), "validationLevel": "strict",
                   "validationAction": "error"}
        if name in collections:
            database.command("collMod", name, **options)
        else:
            database.create_collection(name, **options)
        # Legacy unrelated documents without an ID remain untouched.
        database[name].create_index("id", unique=True, name="stable_id_unique",
                                    partialFilterExpression={"id": {"$type": "string"}})
        if name == "members":
            database[name].create_index("teamId", name="member_team")
        if name == "accounts":
            database[name].create_index("memberId", unique=True, name="account_member_unique",
                                        partialFilterExpression={"memberId": {"$type": "string"}})
    for name, documents in dataset.items():
        for document in documents:
            database[name].replace_one({"id": document["id"], **owner_filter(name)},
                                       copy.deepcopy(document), upsert=True)
    # No pruning: stale members may still be referenced and must not be deleted implicitly.
    return {name: len(documents) for name, documents in dataset.items()}


def seed_database(uri: str, database_name: str, dataset: dict | None = None) -> dict[str, int]:
    validate_local_target(uri, database_name)
    dataset = build_dataset() if dataset is None else dataset
    validate_dataset(dataset)
    try:
        from pymongo import MongoClient
        from pymongo.errors import PyMongoError
    except ImportError as error:
        raise SeedError("Install dependencies: python -m pip install pymongo quickjs.") from error
    try:
        with MongoClient(uri, directConnection=True, connectTimeoutMS=CONNECT_TIMEOUT_MS,
                         serverSelectionTimeoutMS=CONNECT_TIMEOUT_MS,
                         socketTimeoutMS=CONNECT_TIMEOUT_MS) as client:
            database = client[database_name]
            database.command("ping")
            return apply_dataset(database, dataset)
    except PyMongoError as error:
        raise SeedError("Local seed failed. Check MongoDB, schema/index conflicts and permissions; "
                        "no URI or document data is logged. Resolve the conflict and rerun.") from error
