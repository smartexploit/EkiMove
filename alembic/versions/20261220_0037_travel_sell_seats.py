"""Holiday travel: a car departure can be sold as a private trip only.

Revision ID: 20261220_0037
Revises: 20261219_0036
"""

import sqlalchemy as sa
from alembic import op

revision = "20261220_0037"
down_revision = "20261219_0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("travel_departures", sa.Column("sell_seats", sa.Boolean(), nullable=False,
                                                 server_default=sa.true()))


def downgrade() -> None:
    op.drop_column("travel_departures", "sell_seats")
