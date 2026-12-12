import os

import pytest
from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session


@pytest.fixture(scope="session")
def test_engine():
    load_dotenv()
    url = make_url(os.environ["DATABASE_URL"])
    if url.database not in {"adaptiq_dev", "adaptiq_test"}:
        raise RuntimeError("Expected adaptiq_dev or adaptiq_test")

    engine = create_engine(url.set(database="adaptiq_test"), pool_pre_ping=True)
    try:
        yield engine
    finally:
        engine.dispose()


@pytest.fixture
def db(test_engine):
    with test_engine.connect() as connection:
        transaction = connection.begin()
        try:
            with Session(
                bind=connection,
                join_transaction_mode="create_savepoint",
            ) as session:
                yield session
        finally:
            transaction.rollback()
