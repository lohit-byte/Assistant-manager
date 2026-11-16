-- Removes the retired race tracker. Safe to run repeatedly.
DROP TABLE IF EXISTS race_state CASCADE;
ALTER TABLE guilds DROP COLUMN IF EXISTS race_channel_id;
