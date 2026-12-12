"""Update the accounts validator only; never reseed records or grant account roles."""

import argparse
import os
import sys

from pymongo import MongoClient

import database_seed as seed


def update(uri: str, name: str, *, target: str = "local", expected_host: str = "",
           expected_database: str = "") -> None:
    if target == "local":
        seed.validate_local_target(uri, name)
    elif target == "preview":
        seed.validate_deploy_target(uri, name, expected_host, expected_database)
        if not name.endswith("_preview"):
            raise seed.SeedError("RBAC schema updates require a confirmed _preview target.")
    else:
        raise seed.SeedError("Use a local or preview target.")
    options = {"directConnection": True} if target == "local" else {}
    with MongoClient(uri, **options, connectTimeoutMS=5000, serverSelectionTimeoutMS=5000,
                     socketTimeoutMS=5000) as client:
        database = client[name]
        if "accounts" not in database.list_collection_names():
            raise seed.SeedError("Initialize the domain schema before updating its validator.")
        validator = seed.schema_for("accounts")
        if database.accounts.count_documents({"$nor": [validator]}, limit=1):
            raise seed.SeedError("Existing accounts fail the new schema; resolve invalid records privately first.")
        database.command("collMod", "accounts", validator=validator,
                         validationLevel="strict", validationAction="error")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=("local", "preview"), default="local")
    arguments = parser.parse_args()
    if os.environ.get("DATABASE_ENABLED", "").strip().lower() != "true":
        raise seed.SeedError("DATABASE_ENABLED must be true for database operations.")
    update(os.environ.get("DATABASE_URI", ""), os.environ.get("DATABASE_NAME", ""),
           target=arguments.target, expected_host=os.environ.get("DATABASE_DEPLOY_HOST", ""),
           expected_database=os.environ.get("DATABASE_DEPLOY_NAME", ""))
    print("Updated the accounts validator; account data and roles were preserved.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except seed.SeedError as error:
        print(f"RBAC schema update failed: {error}", file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        print("RBAC schema update failed; check connectivity and permissions privately.", file=sys.stderr)
        raise SystemExit(1)
