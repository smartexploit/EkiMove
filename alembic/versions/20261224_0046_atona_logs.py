"""Atọ́nà keeps its questions and replies for 60 days, with ratings and gaps.

Revision ID: 20261224_0046
Revises: 20261222_0045
"""

import sqlalchemy as sa
from alembic import op

revision = "20261224_0046"
down_revision = "20261222_0045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "atona_logs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("token", sa.String(32), nullable=False, unique=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("role", sa.String(16), nullable=False, server_default="guest"),
        sa.Column("question", sa.Text(), nullable=False),
        sa.Column("reply", sa.Text(), nullable=False),
        sa.Column("tools", sa.String(300), nullable=True),
        sa.Column("gap", sa.String(200), nullable=True),
        sa.Column("helpful", sa.Boolean(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_atona_logs_user_id", "atona_logs", ["user_id"])
    op.create_index("ix_atona_logs_created_at", "atona_logs", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_atona_logs_created_at", table_name="atona_logs")
    op.drop_index("ix_atona_logs_user_id", table_name="atona_logs")
    op.drop_table("atona_logs")
