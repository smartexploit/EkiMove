"""Pickup notes: a short line telling the driver where to find the passenger.

Revision ID: 20261214_0033
Revises: 20261214_0032
"""

import sqlalchemy as sa
from alembic import op

revision = "20261214_0033"
down_revision = "20261214_0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ride_requests", sa.Column("pickup_note", sa.String(200), nullable=True))


def downgrade() -> None:
    op.drop_column("ride_requests", "pickup_note")
