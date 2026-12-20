# The draft of a list

What the owner sees between `/todo <name>` and publishing: the card while it is still theirs alone.
Each state is photographed on a list of its own, so nothing of the first is left in the second.

## Steps

As **user-1**, in the channel "neque":

1. Send `/todo Release 2.0` in the channel. A draft card appears. → take `empty`.
2. Send `/todo Release 2.0` once more, for a second draft, and work on that one.
3. Add the items "Write release notes", "Update the changelog" and "Tag the release", in that order, and
   save them. Do not publish. → take `filled`.

## States

- `empty`: after step 1 — the draft just created, nothing in it yet. The card alone.
- `filled`: after step 3 — the draft with its three items, ready to publish. The card alone.
