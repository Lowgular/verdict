# The owner's card

A published list as its owner sees it in the channel: the items, who checked what, the ring that says how
much is done, and the deadline. Each state is photographed on a list of its own.

## Steps

Set up, any way that works (the page, or the app's API as the person named):

1. As **user-1**: make a list "Release 2.0" with the items "Write release notes", "Update the changelog"
   and "Tag the release", in that order, give it a deadline 3 days from now, and publish it.
2. As **keith.ryan**: check "Write release notes" on that list.
3. As **user-1**: make and publish a second list exactly like the first (same name, items and deadline).
   Nobody checks anything on it.

Then, on the page, as **user-1**:

4. Open the channel and find the first list. → take `card`.
5. Find the second list. → take `nothing-done`.

The baseline pictures were taken with the deadline set two days earlier, so their time bar is part-way
along; here it starts full. That difference is expected: do not write to the app's data to remove it.

## States

- `card`: at step 4 — one item of three done, checked by keith.ryan. The card alone.
- `nothing-done`: at step 5 — nothing done, the ring empty. The card alone.
