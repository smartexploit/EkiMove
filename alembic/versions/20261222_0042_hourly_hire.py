"""Car by the hour: hire fields on departures, and which drivers take hires.

Revision ID: 20261222_0042
Revises: 20261221_0041
"""

import sqlalchemy as sa
from alembic import op

revision = "20261222_0042"
down_revision = "20261221_0041"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("drivers", sa.Column("hire_listed", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("travel_departures", sa.Column("hire_hours", sa.Integer(), nullable=True))
    op.add_column("travel_departures", sa.Column("hire_status", sa.String(12), nullable=True))
    op.add_column("travel_departures", sa.Column("hire_offer_driver_id", sa.Integer(), nullable=True))
    op.add_column("travel_departures", sa.Column("hire_offer_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("travel_departures", sa.Column("hire_declined", sa.Text(), nullable=True))
    for col in ("hire_hours", "hire_status", "hire_offer_driver_id"):
        op.create_index(f"ix_travel_departures_{col}", "travel_departures", [col])


def downgrade() -> None:
    for col in ("hire_offer_driver_id", "hire_status", "hire_hours"):
        op.drop_index(f"ix_travel_departures_{col}", table_name="travel_departures")
    for col in ("hire_declined", "hire_offer_expires_at", "hire_offer_driver_id", "hire_status", "hire_hours"):
        op.drop_column("travel_departures", col)
    op.drop_column("drivers", "hire_listed")
