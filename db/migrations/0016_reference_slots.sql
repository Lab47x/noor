-- IDs of the actual images loaded for the provider adapter, in argument order.
-- NULL distinguishes historical or refused jobs from an empty reference list.
ALTER TABLE jobs ADD COLUMN loaded_reference_ids uuid[];
