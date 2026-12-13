"""Guarded local seed and Atlas schema initialization for the domain graph."""

from __future__ import annotations

import copy
import json
import os
import re
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

PROJECT_ROOT = Path(__file__).resolve().parents[2]
CONNECT_TIMEOUT_MS = 5_000
SEED_SOURCE = "179fc-local-domain-v1"
MEMBER_SOURCE = "frontend/src/mocks/members.js:members"
ACCOUNT_ROLES = ("club_admin", "coach", "media", "member")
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


def validate_deploy_target(uri: str, database_name: str, expected_host: str,
                           expected_database: str) -> None:
    """Require independent target confirmation and verified TLS for Atlas writes."""
    if (not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,62}", database_name)
            or database_name.endswith("_local") or database_name != expected_database):
        raise SeedError("Deploy DATABASE_NAME must match DATABASE_DEPLOY_NAME and not end in _local.")
    try:
        parsed = urlsplit(uri)
        insecure = any(
            (key.lower() in {"tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames", "directconnection"}
             and value.lower() == "true")
            or (key.lower() in {"tls", "ssl"} and value.lower() == "false")
            for key, value in parse_qsl(parsed.query)
        )
        valid = (
            parsed.scheme == "mongodb+srv" and bool(expected_host)
            and parsed.hostname == expected_host.lower()
            and bool(re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+mongodb\.net", expected_host.lower()))
            and bool(parsed.username) and bool(parsed.password)
            and not re.search(r"[<>\s]", uri)
            and parsed.port is None and "," not in parsed.netloc
            and parsed.path in {"", "/", f"/{database_name}"}
            and not parsed.fragment and not insecure
        )
    except ValueError:
        valid = False
    if not valid:
        raise SeedError("Deploy requires a credentialed Atlas SRV URI matching DATABASE_DEPLOY_HOST with verified TLS.")


def load_local_environment(environment_file: Path | None = None) -> None:
    environment_file = environment_file or PROJECT_ROOT / "backend" / ".env"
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
    if collection == "refresh_sessions":
        token_hash = {"bsonType": "string", "pattern": r"^[a-f0-9]{64}\z"}
        properties = {
            "_id": {"bsonType": "string", "pattern": r"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z"},
            "accountId": {"bsonType": "string", "minLength": 1},
            "currentHash": token_hash,
            "usedHashes": {"bsonType": "array", "maxItems": 1000, "uniqueItems": True,
                           "items": token_hash},
            "rotations": {"bsonType": "int", "minimum": 0, "maximum": 1000},
            "createdAt": {"bsonType": "date"},
            "expiresAt": {"bsonType": "date"},
            "revokedAt": {"bsonType": ["date", "null"]},
        }
        return {"$jsonSchema": {"bsonType": "object", "required": list(properties),
                                "additionalProperties": False, "properties": properties}}
    fields = {
        "teams": ("id", "name"),
        "members": ("id", "name", "role", "team", "teamId"),
        "accounts": ("id", "memberId", "role"),
    }[collection]
    properties = {field: {"bsonType": "string", "minLength": 1} for field in fields}
    if collection == "accounts":
        properties["role"]["enum"] = list(ACCOUNT_ROLES)
        # Optional credentials: Legacy synthetic accounts stay unable to sign in.
        properties["loginIdentifiers"] = {
            "bsonType": "array", "minItems": 1, "maxItems": 2, "uniqueItems": True,
            "items": {"bsonType": "string", "pattern": r"^[a-z0-9][a-z0-9._+@-]{0,253}\z"},
        }
        properties["passwordHash"] = {
            "bsonType": "string",
            "pattern": r"^scrypt\$131072\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}\z",
        }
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
    for name in [*dataset, "refresh_sessions"]:
        options = {"validator": schema_for(name), "validationLevel": "strict",
                   "validationAction": "error"}
        if name in collections:
            database.command("collMod", name, **options)
        else:
            database.create_collection(name, **options)
        if name == "refresh_sessions":
            database[name].create_index("expiresAt", expireAfterSeconds=0,
                                        name="refresh_session_expiry")
            database[name].create_index("accountId", name="refresh_session_account")
            continue
        # Legacy unrelated documents without an ID remain untouched.
        database[name].create_index("id", unique=True, name="stable_id_unique",
                                    partialFilterExpression={"id": {"$type": "string"}})
        if name == "members":
            database[name].create_index("teamId", name="member_team")
        if name == "accounts":
            database[name].create_index("memberId", unique=True, name="account_member_unique",
                                        partialFilterExpression={"memberId": {"$type": "string"}})
            database[name].create_index("loginIdentifiers", unique=True,
                                        name="account_login_identifier_unique",
                                        partialFilterExpression={"loginIdentifiers": {"$type": "array"}})
    for name, documents in dataset.items():
        for document in documents:
            selector = {"id": document["id"], **owner_filter(name)}
            if name == "accounts":
                # Reseeding synthetic graph fields must not erase provisioned credentials.
                database[name].update_one(selector, {"$set": copy.deepcopy(document)}, upsert=True)
            else:
                database[name].replace_one(selector, copy.deepcopy(document), upsert=True)
    # No pruning: stale members may still be referenced and must not be deleted implicitly.
    return {name: len(documents) for name, documents in dataset.items()}


def seed_database(uri: str, database_name: str, dataset: dict | None = None, *,
                  target: str = "local", expected_host: str = "", expected_database: str = "",
                  initialize_only: bool = False) -> dict[str, int]:
    if target == "local":
        validate_local_target(uri, database_name)
    elif target == "deploy":
        validate_deploy_target(uri, database_name, expected_host, expected_database)
        if not initialize_only and not database_name.endswith("_preview"):
            raise SeedError("Synthetic deploy seed is allowed only on an explicitly confirmed _preview database.")
    else:
        raise SeedError("Seed target must be local or deploy.")
    if initialize_only:
        dataset = {name: [] for name in ("teams", "members", "accounts")}
    else:
        dataset = build_dataset() if dataset is None else dataset
    validate_dataset(dataset)
    try:
        from pymongo import MongoClient
        from pymongo.errors import PyMongoError
    except ImportError as error:
        raise SeedError("Install dependencies: python -m pip install pymongo quickjs.") from error
    try:
        connection_options = {"directConnection": True} if target == "local" else {}
        with MongoClient(uri, **connection_options, connectTimeoutMS=CONNECT_TIMEOUT_MS,
                         serverSelectionTimeoutMS=CONNECT_TIMEOUT_MS,
                         socketTimeoutMS=CONNECT_TIMEOUT_MS) as client:
            database = client[database_name]
            database.command("ping")
            if initialize_only and any(database[name].count_documents({}, limit=1)
                                       for name in database.list_collection_names()):
                raise SeedError("Empty initialization refuses a nonempty database; no schema or data changed.")
            return apply_dataset(database, dataset)
    except PyMongoError as error:
        raise SeedError("Database seed failed. Check connectivity, schema/index conflicts and permissions; "
                        "no URI or document data is logged. Resolve the conflict and rerun.") from error
