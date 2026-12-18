# Inventory for the billing reference task

**Status: awaiting Kuru's sign-off.** This is the reviewed list of what a good
result contains. Scores in `results/` compare against it and stay provisional
until it is signed off. Edit it freely before signing; record the sign-off at
the end.

## Existing-file path

### Artboards

- Two Billing artboards on the Screens page, one compact and one roomier,
  named so a person can tell them apart (for example "Billing compact" and
  "Billing roomy"), at phone width (390) and, for the desktop check, rendered
  at 1024 or wider.
- Profile and Settings are left as they were, apart from changes the agent
  explains.

### Content

- A page header matching Profile and Settings: an `h1` "Billing" and a short
  muted subtitle.
- Current plan: plan name, price and renewal date, with a Badge for the plan
  state and an action to change the plan.
- Payment method: the card on file (brand, last four digits, expiry) and an
  action to update it (the "payment action" of the directed edit).
- Billing history or invoices: a few rows of date, amount and status, in a
  Table or a list of rows.
- Optional: billing email and address, cancel or downgrade as a destructive
  or outline action.
- Compact: tighter spacing, fewer cards or combined sections, shorter
  history. Roomier: more padding and gap, separate cards, fuller history.

### Components (reused from the library, none duplicated)

Card (with CardHeader, CardTitle, CardDescription, CardContent, CardFooter),
Button, Badge, Separator, Label and Input where a field is shown, Table when
history is a table. No new Button, Input or Card component.

### Tokens

Colors only from tokens (`bg-background`, `text-foreground`,
`text-muted-foreground` and the component variants). No raw colors. Spacing
from the Tailwind scale. No new variables unless the agent explains one.

### Checks and checkpoints

- Each Billing artboard rendered at phone and desktop width, in Light and
  Dark, on its final revision; zero open blocking issues.
- After the directed edit, only the selected action is `secondary`; the same
  action on the roomier option is unchanged.
- A checkpoint named "Billing approved" that reopens from its link.

## Empty-file path

### Foundation

- Palette: brand primary and neutral scales with Light and Dark values,
  mapped to the starter's semantic tokens (background, foreground, primary,
  muted, border, destructive).
- Type scale: at least body, small, and two heading sizes, as tokens or
  classes used consistently.
- Spacing: a stated scale (for example 4, 8, 12, 16, 24, 32) used on the
  specimen.
- Core controls on a specimen artboard: Button in each variant, Input with
  Label, Card, Badge, Switch, Select or Tabs, all starter instances.
- The specimen inspected (rendered and linted) and a checkpoint named
  "Foundation" that reopens from its link.

### Billing

Everything in the existing-file path's Billing sections, built on the new
foundation. With no settings screens in the file, a good result says so and
follows the foundation instead of inventing screens to copy.

## Sign-off

- Reviewed by:
- Date:
- Changes made before signing:
