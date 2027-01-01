-- The notes on pictures, for the `supabase` notes adapter. Run this once in your project's SQL editor.
-- The local process (server/notes/supabase-store.mjs) reads and writes this table through Supabase's REST API
-- with the service role key; the browser never talks to Supabase. The `file` adapter keeps the same fields
-- in ./notes.json.

-- A reviewer's note on a picture of a run's UI: their own words, pinned to a point.
create table if not exists public.ui_notes (
  id          uuid primary key default gen_random_uuid(),
  reviewer    text not null,
  -- which run the picture is of (the name of the folder that has run.json), and the facts of that run a reviewer compares by
  run         text not null,
  env         text,
  task        text,
  agent       text,
  model       text,
  -- which picture: the part of the UI and the condition it is in, the screenshot id and the state, e.g. list-owner / card
  screen      text not null,
  state       text not null,
  picture     text not null default 'built' check (picture in ('built', 'window', 'reference')),
  -- where on that picture, in percent of its width and height
  x           numeric(5,2) not null check (x between 0 and 100),
  y           numeric(5,2) not null check (y between 0 and 100),
  note        text not null check (length(btrim(note)) > 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table  public.ui_notes          is 'Open-coding notes on UI screenshots of runs: one row per note, in the reviewer''s own words.';
comment on column public.ui_notes.reviewer is 'Who wrote the note. A plain id, no users table.';
comment on column public.ui_notes.run      is 'The run''s folder name.';
comment on column public.ui_notes.env      is 'The environment (the app under test) the run was made in, copied from the run.';
comment on column public.ui_notes.task     is 'The task the run was given, copied from the run.';
comment on column public.ui_notes.agent    is 'The agent or skill set that built it, copied from the run.';
comment on column public.ui_notes.model    is 'The model that built it, copied from the run.';
comment on column public.ui_notes.screen   is 'The part of the UI photographed.';
comment on column public.ui_notes.state    is 'The condition that part is in.';
comment on column public.ui_notes.picture  is 'Which picture of that state the point is on: the part alone (built), the whole window, or a reference shown beside it.';
comment on column public.ui_notes.x        is 'Horizontal position of the note on the picture, percent of its width.';
comment on column public.ui_notes.y        is 'Vertical position of the note on the picture, percent of its height.';
comment on column public.ui_notes.note     is 'The reviewer''s words, stored exactly as written.';

create index if not exists ui_notes_run_idx      on public.ui_notes (run);
create index if not exists ui_notes_state_idx    on public.ui_notes (env, task, screen, state);
create index if not exists ui_notes_reviewer_idx on public.ui_notes (reviewer);

-- Only the service key (the local app's server) reads and writes: row level security on, no policies.
alter table public.ui_notes enable row level security;

-- A new Supabase project gives its API roles no rights on a new table. The local server uses the service key:
-- it may read and write the notes. The public roles get nothing: nobody reaches this table from a browser.
grant select, insert, update, delete on public.ui_notes to service_role;
revoke all on public.ui_notes from anon, authenticated;

-- Notes on the code (`view code`): free text on a pointer — a syntax node of one file of a run's code.
-- path is relative to the checkout; side is the agent's code (modified) or the code before it (original);
-- kind is the node the selection snapped to (null for plain lines); from/to are 1-based, as the editor counts;
-- snippet is the node's text when the note was made.
create table public.code_notes (
  id uuid primary key default gen_random_uuid(),
  reviewer text not null,
  run text not null,
  env text,
  task text,
  agent text,
  model text,
  path text not null,
  side text not null default 'modified' check (side in ('modified', 'original')),
  kind text,
  from_line integer not null check (from_line >= 1),
  from_char integer not null check (from_char >= 1),
  to_line integer not null check (to_line >= 1),
  to_char integer not null check (to_char >= 1),
  snippet text not null default '',
  note text not null check (length(btrim(note)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (to_line > from_line or (to_line = from_line and to_char >= from_char))
);
create index code_notes_run on public.code_notes (run);
create index code_notes_task_path on public.code_notes (env, task, path);
create index code_notes_reviewer on public.code_notes (reviewer);
alter table public.code_notes enable row level security;
grant select, insert, update, delete on public.code_notes to service_role;
revoke all on public.code_notes from anon, authenticated;

-- Notes on the features (`view features`): free text on a scenario, or on one of its steps, and on the trace's
-- action that was selected when it was made. step is the tester's number of the step (background first), null
-- for the scenario as a whole; step_text, the step's words then; person, whose browser and trace.
create table public.feature_notes (
  id uuid primary key default gen_random_uuid(),
  reviewer text not null,
  run text not null,
  env text,
  task text,
  agent text,
  model text,
  scenario text not null,
  feature text,
  step integer check (step is null or step >= 1),
  step_text text,
  person text,
  action text,
  -- the action's place inside its step's group; an older table: alter table public.feature_notes add column ordinal integer;
  ordinal integer check (ordinal is null or ordinal >= 1),
  -- a pin on the step's picture, in percent; an older table: alter table public.feature_notes add column x real, add column y real;
  x real check (x is null or (x >= 0 and x <= 100)),
  y real check (y is null or (y >= 0 and y <= 100)),
  -- the panel open when it was written: network, console (:all for the whole run); an older table: alter table public.feature_notes add column panel text;
  panel text check (panel is null or panel ~ '^(network|console)(:all)?$'),
  -- what it says is wrong, what was decided of it, and the checksum of the scenario's steps when it was written;
  -- an older table: alter table public.feature_notes add column target text check (target is null or target in ('app', 'scenario', 'tester')),
  --   add column state text not null default 'open' check (state in ('open', 'accepted', 'rejected', 'closed')), add column checksum text;
  target text check (target is null or target in ('app', 'scenario', 'tester')),
  state text not null default 'open' check (state in ('open', 'accepted', 'rejected', 'closed')),
  checksum text,
  note text not null check (length(btrim(note)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index feature_notes_run on public.feature_notes (run);
create index feature_notes_task_scenario on public.feature_notes (env, task, scenario);
create index feature_notes_reviewer on public.feature_notes (reviewer);
alter table public.feature_notes enable row level security;
grant select, insert, update, delete on public.feature_notes to service_role;
revoke all on public.feature_notes from anon, authenticated;
