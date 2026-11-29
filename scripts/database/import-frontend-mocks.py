"""Import the current synthetic frontend mocks into a guarded local MongoDB target."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from database_seed import (
    SeedError, apply_dataset, build_dataset, load_local_environment, validate_local_target,
)


CONNECT_TIMEOUT_MS = 5_000
SCRIPT_DIRECTORY = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIRECTORY.parent.parent


@dataclass(frozen=True)
class MockSource:
    collection: str
    export_name: str
    file: str


MOCK_SOURCES = (
    MockSource("members", "members", "frontend/src/mocks/members.js"),
    MockSource("dashboard_stats", "dashboardStats", "frontend/src/mocks/dashboard.js"),
    MockSource("dashboard_posts", "teamPosts", "frontend/src/mocks/dashboard.js"),
    MockSource("events", "upcomingEvents", "frontend/src/mocks/dashboard.js"),
    MockSource("help_guides", "guides", "frontend/src/mocks/help.js"),
    MockSource(
        "help_article_details",
        "articleDetails",
        "frontend/src/mocks/help.js",
    ),
    MockSource("help_search_entries", "articles", "frontend/src/mocks/help.js"),
    MockSource("posts", "posts", "frontend/src/mocks/posts.js"),
    MockSource("post_statuses", "PostStatus", "frontend/src/mocks/posts.js"),
    MockSource("settings", "initialSettings", "frontend/src/mocks/settings.js"),
)


ImporterError = SeedError


def read_environment_value(name: str) -> str:
    value = os.environ.get(name, "")
    return value.strip() if isinstance(value, str) else ""


def load_mock_export(source: MockSource) -> Any:
    try:
        import quickjs
    except ImportError as error:
        raise ImporterError(
            "The importer requires the quickjs package. Run python -m pip install pymongo quickjs."
        ) from error

    source_path = PROJECT_ROOT / source.file
    source_code = source_path.read_text(encoding="utf-8")
    executable_code = re.sub(r"^export\s+const\s+", "const ", source_code, flags=re.MULTILINE)
    executable_code = f"{executable_code}\nJSON.stringify({source.export_name});"

    try:
        serialized_value = quickjs.Context().eval(executable_code)
        value = json.loads(serialized_value)
    except Exception as error:
        raise ImporterError(
            f"Unable to read expected export {source.export_name} from {source.file}."
        ) from error

    return value


def create_documents(source: MockSource, value: Any) -> list[dict[str, Any]]:
    entries = value if isinstance(value, list) else [value]
    source_label = f"{source.file}:{source.export_name}"
    documents: list[dict[str, Any]] = []

    for index, entry in enumerate(entries, start=1):
        if not isinstance(entry, dict):
            raise ImporterError(f"{source_label} must contain object values.")

        document = json.loads(json.dumps(entry))
        candidate_id = document.get("id")
        mock_id = candidate_id if isinstance(candidate_id, str) and candidate_id else f"{source.export_name}-{index}"
        document["mockId"] = mock_id
        document["_mockImport"] = {"source": source_label}
        documents.append(document)

    if len({document["mockId"] for document in documents}) != len(documents):
        raise ImporterError(f"{source_label} contains duplicate mock IDs.")

    return documents


def source_result(source: MockSource, documents: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "collection": source.collection,
        "documents": len(documents),
        "source": f"{source.file}:{source.export_name}",
    }


def validate_mock_sources() -> list[dict[str, Any]]:
    results = []
    for source in MOCK_SOURCES:
        value = load_mock_export(source)
        if source.collection == "members":
            build_dataset(value)
        results.append(source_result(source, create_documents(source, value)))
    return results


def print_results(results: list[dict[str, Any]], action: str) -> None:
    for result in results:
        print(f"{result['collection']}: {result['documents']} ({result['source']})")
    document_count = sum(result["documents"] for result in results)
    print(f"{action} {document_count} mock documents.")


def import_sources(uri: str, database_name: str) -> list[dict[str, Any]]:
    validate_local_target(uri, database_name)
    # Validate all source exports and the full domain graph before any database write.
    prepared = [(source, create_documents(source, load_mock_export(source)))
                for source in MOCK_SOURCES]
    dataset = build_dataset(next(documents for source, documents in prepared
                                 if source.collection == "members"))
    try:
        from pymongo import MongoClient, ReplaceOne
        from pymongo.errors import PyMongoError
    except ImportError as error:
        raise ImporterError(
            "The importer requires the pymongo package. Run python -m pip install pymongo quickjs."
        ) from error

    try:
        with MongoClient(
            uri,
            directConnection=True,
            connectTimeoutMS=CONNECT_TIMEOUT_MS,
            serverSelectionTimeoutMS=CONNECT_TIMEOUT_MS,
            socketTimeoutMS=CONNECT_TIMEOUT_MS,
        ) as client:
            database = client[database_name]
            database.command("ping")
            apply_dataset(database, dataset)
            results = []

            for source, documents in prepared:
                if source.collection == "members":
                    results.append(source_result(source, documents))
                    continue
                source_label = f"{source.file}:{source.export_name}"
                collection = database[source.collection]

                if documents:
                    collection.bulk_write(
                        [
                            ReplaceOne(
                                {"_mockImport.source": source_label, "mockId": document["mockId"]},
                                document,
                                upsert=True,
                            )
                            for document in documents
                        ],
                        ordered=True,
                    )

                collection.delete_many(
                    {
                        "_mockImport.source": source_label,
                        "mockId": {"$nin": [document["mockId"] for document in documents]},
                    }
                )
                results.append(source_result(source, documents))
            return results
    except PyMongoError as error:
        raise ImporterError(
            "Local import failed. Check MongoDB, schema/index conflicts and permissions."
        ) from error


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate mock source mappings without reading .env or connecting to MongoDB.",
    )
    return parser.parse_args()


def main() -> int:
    arguments = parse_arguments()
    if arguments.dry_run:
        print_results(validate_mock_sources(), "Validated")
        return 0

    load_local_environment()
    if read_environment_value("DATABASE_ENABLED").lower() != "true":
        raise ImporterError("DATABASE_ENABLED must be true when importing frontend mocks.")

    uri = read_environment_value("DATABASE_URI")
    database_name = read_environment_value("DATABASE_NAME")
    validate_local_target(uri, database_name)
    print_results(import_sources(uri, database_name), "Imported")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ImporterError as error:
        print(f"Mock import failed: {error}", file=sys.stderr)
        raise SystemExit(1) from error
