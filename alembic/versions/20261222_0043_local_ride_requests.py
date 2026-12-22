"""Car rides agreed with a driver in the chat.

Revision ID: 20261222_0043
Revises: 20261222_0042
"""

import sqlalchemy as sa
from alembic import op

revision = "20261222_0043"
down_revision = "20261222_0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("private_requests", sa.Column("kind", sa.String(8), nullable=False, server_default="travel"))
    op.add_column("travel_departures", sa.Column("local_ride", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("travel_departures", "local_ride")
    op.drop_column("private_requests", "kind")
