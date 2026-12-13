"""Provision one synthetic JWT login in an isolated loopback-only manual database."""

import argparse
from datetime import datetime, timezone
import getpass
import hashlib
import re
import secrets
import sys

from pymongo import MongoClient

import database_seed as seed

DEFAULT_DATABASE = "179fc_jwt_manual_local"
IDENTIFIER = "jwt-manual@example.invalid"
MEMBER_ID = "jwt-manual-member"
ACCOUNT_ID = "account-" + MEMBER_ID


def validate_target(uri: str, name: str) -> None:
    seed.validate_local_target(uri, name)
    if not re.fullmatch(r"179fc_jwt_manual(?:_[a-z0-9]+)?_local", name):
        raise seed.SeedError("Use an isolated 179fc_jwt_manual[_tag]_local database.")


def provision(uri: str, name: str, password: str) -> dict:
    validate_target(uri, name)
    if not isinstance(password, str) or not 1 <= len(password.encode("utf-16-le")) // 2 <= 1024:
        raise seed.SeedError("Password must contain 1 to 1024 UTF-16 code units.")
    dataset = seed.build_dataset([
        {"id": MEMBER_ID, "name": "Synthetic JWT Member", "role": "Player", "team": "First Team"},
    ])
    with MongoClient(uri, directConnection=True, connectTimeoutMS=5000,
                     serverSelectionTimeoutMS=5000, socketTimeoutMS=5000) as client:
        database = client[name]
        # Refuse any unrelated data before DDL or writes, including on reruns.
        for collection in database.list_collection_names():
            if collection == "refresh_sessions":
                if database[collection].count_documents({"accountId": {"$ne": ACCOUNT_ID}}, limit=1):
                    raise seed.SeedError("Manual JWT database contains unrelated sessions.")
                continue
            if collection not in dataset:
                raise seed.SeedError("Manual JWT database contains unrelated collections.")
            expected_ids = {document["id"] for document in dataset[collection]}
            records = list(database[collection].find({}, {"id": 1, "_localSeed": 1, "_mockImport": 1})
                           .limit(len(expected_ids) + 1))
            if len(records) > len(expected_ids) or any(
                record.get("id") not in expected_ids or not seed.is_owned(collection, record)
                for record in records
            ):
                raise seed.SeedError("Manual JWT database contains unrelated records.")
        salt = secrets.token_bytes(16)
        derived = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=131072, r=8, p=1,
                                 dklen=64, maxmem=256 * 1024 * 1024)
        password_hash = f"scrypt$131072$8$1${salt.hex()}${derived.hex()}"
        seed.apply_dataset(database, dataset)
        database.accounts.update_one(
            {"id": ACCOUNT_ID, **seed.owner_filter("accounts")},
            {"$set": {"loginIdentifiers": [IDENTIFIER, "jwt-manual"], "passwordHash": password_hash}},
        )
        # Explicit local credential rotation must also invalidate this account's refresh families.
        database.refresh_sessions.update_many(
            {"accountId": ACCOUNT_ID, "revokedAt": None},
            {"$set": {"revokedAt": datetime.now(timezone.utc)}},
        )
    return {"id": ACCOUNT_ID, "memberId": MEMBER_ID, "role": "member", "identifier": IDENTIFIER}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uri", default="mongodb://127.0.0.1:27017")
    parser.add_argument("--database-name", default=DEFAULT_DATABASE)
    args = parser.parse_args()
    try:
        validate_target(args.uri, args.database_name)
        if not sys.stdin.isatty():
            raise seed.SeedError("Run interactively to enter a private password without echo.")
        password = getpass.getpass("Synthetic account password: ")
        if password != getpass.getpass("Confirm password: "):
            raise seed.SeedError("Passwords do not match.")
        provision(args.uri, args.database_name, password)
    except (seed.SeedError, KeyboardInterrupt) as error:
        print(str(error) or "Provisioning cancelled.", file=sys.stderr)
        return 1
    except Exception:
        print("Provisioning failed. Check the isolated local target, ownership and MongoDB availability.", file=sys.stderr)
        return 1
    print(f"Synthetic account ready: {IDENTIFIER}. Use the password you entered; it is not printed or saved to a file.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
