CREATE TABLE ledger_heads (
    owner TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL,
    CONSTRAINT revision_cas CHECK (revision >= 1)
) STRICT;
--> statement-breakpoint
CREATE TABLE journal (
    owner TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    id TEXT NOT NULL,
    at TEXT NOT NULL,
    type TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (owner, seq),
    UNIQUE (owner, id),
    FOREIGN KEY (owner) REFERENCES ledger_heads(owner)
) STRICT;
--> statement-breakpoint
CREATE TABLE originals (
    owner TEXT NOT NULL,
    hash TEXT NOT NULL,
    source TEXT NOT NULL,
    part_count INTEGER NOT NULL CHECK (part_count BETWEEN 1 AND 100),
    PRIMARY KEY (owner, hash),
    FOREIGN KEY (owner) REFERENCES ledger_heads(owner)
) STRICT;
--> statement-breakpoint
CREATE TABLE original_parts (
    owner TEXT NOT NULL,
    hash TEXT NOT NULL,
    part_no INTEGER NOT NULL CHECK (part_no BETWEEN 1 AND 100),
    text TEXT NOT NULL,
    PRIMARY KEY (owner, hash, part_no),
    FOREIGN KEY (owner, hash) REFERENCES originals(owner, hash)
) STRICT;
