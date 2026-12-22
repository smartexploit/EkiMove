"""Car hire: pay after a driver accepts, Paystack checkout, and a chat with the driver.

Revision ID: 20261222_0044
Revises: 20261222_0043
"""

import sqlalchemy as sa
from alembic import op

revision = "20261222_0044"
down_revision = "20261222_0043"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("travel_departures", sa.Column("hire_pay_by", sa.DateTime(timezone=True), nullable=True))
    op.add_column("travel_card_checkouts",
                  sa.Column("provider", sa.String(12), nullable=False, server_default="interswitch"))
    op.create_table(
        "hire_messages",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("departure_id", sa.Integer(), sa.ForeignKey("travel_departures.id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("sender_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_hire_messages_departure_id", "hire_messages", ["departure_id"])


def downgrade() -> None:
    op.drop_index("ix_hire_messages_departure_id", table_name="hire_messages")
    op.drop_table("hire_messages")
    op.drop_column("travel_card_checkouts", "provider")
    op.drop_column("travel_departures", "hire_pay_by")
