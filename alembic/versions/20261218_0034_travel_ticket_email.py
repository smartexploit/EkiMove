"""Travel tickets by email: where each booking's ticket is sent.

Revision ID: 20261218_0034
Revises: 20261214_0033
"""

import sqlalchemy as sa
from alembic import op

revision = "20261218_0034"
down_revision = "20261214_0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("travel_bookings", sa.Column("ticket_email", sa.String(254), nullable=True))


def downgrade() -> None:
    op.drop_column("travel_bookings", "ticket_email")
