# Loans

Volunteers of a tool library see at any time which tool is out, who has it and when it is due.

## Why

Loans are written on paper cards. Cards get lost, nobody notices a late return, and a member at the counter waits while volunteers search.

## Behavior

- A volunteer lends a tool in one step: pick the member, pick the tool, done.
- A loan lasts 14 days. The member sees the due date before the loan is confirmed.
- A late loan is at the top of the list until the tool is back.
- A returned tool can be lent again at once, unless it was marked as damaged.

## Limits

- No payments and no deposits.
- One library, one counter. No accounts for members.
- It works without an internet connection. Reminders go out when the connection is back.
- A member whose membership has run out can return tools but not borrow any.

## What goes away

### Paper cards

Existing cards are entered once, then the box is closed.

- replaced by: [Loan](#loan)

## Screens

### Counter list

Decides the order and the content of the list on a wide window.

- file: [loan-list.png](design-assets/D-002/loan-list.png)
- shows: [Loan](#loan)

### Return dialog

Decides the steps for taking a tool back, including a damaged one.

- file: [return-dialog.html](design-assets/D-002/return-dialog.html)
- shows: [Loan](#loan)
- shows: [Tool](#tool)

## Parts

### Loan

One tool, one member, a start and a due date. It ends when the tool is back and is kept after that.

- contains: [Tool](#tool)
- belongs to: [Member](D-001#member)
- code: `src/loans/`, `POST /loans`

### Tool

A thing with a label and a state: available, lent or damaged.

### Reminder

An email to the member two days before the due date and on every third day after it.

- belongs to: [Loan](#loan)
- sent to: [Member](D-001#member)

## Decisions

### Fourteen days for every tool

2026-03-02, library team. One rule for all tools is easier to explain than a period per tool.

- concerns: [Loan](#loan)

### No fines for late returns

2026-03-09, library team. Reminders come first. Fines would need payments, which are out of scope.

- concerns: [Reminder](#reminder)

## Assumptions

- 2026-03-10, agent planner: A member can have several loans at the same time, without an upper limit.
- 2026-03-10, agent planner: A damaged tool stays in the list and is marked, so that nobody
  looks for it on the shelf.

## Open questions

### Who may extend a loan?

Nobody can extend a loan today, so some tools come back late.

- Only volunteers: they keep the overview, but somebody has to be at the counter.
- Members too, through a link in the reminder: less work, and tools stay away longer.

Recommended: Members too, once per loan. Most tools are free the week after.

- concerns: [Loan](#loan)
