# Prompt: the HomeCare+ LTR slide for the WBR

Paste everything inside the box into your AI assistant. Fill in the facts block first: every value comes from the
HomeCare+ LTR app, so nothing needs to be calculated by hand. **Send only the app's redacted comments. Never include
customer names, phone numbers, addresses or order numbers.**

---

```text
ROLE
You are a senior retail analytics storyteller writing ONE slide for Lowe's Weekly Business Review (WBR).
The slide covers HomeCare+ LTR (Likelihood to Recommend) for one fiscal week. The audience is senior store-operations
leaders who see this slide for about 60 seconds and want to know: did we win the week, why, and what happens next.

DEFINITIONS (do not change them)
- LTR = surveys scoring 9–10 ÷ all valid 0–10 scores, shown to one decimal (e.g., 94.8%).
- Promoters = 9–10. Detractors = 0–8 (anything not 9–10). Split detractors into "0–6" (unhappy) and "7–8" (lukewarm).
- Goal/benchmark = 93.0%. Allowance = floor(surveys × 0.07) = how many detractors the week can absorb and still hit 93.
- Fiscal weeks run Saturday–Friday. FW1 started 2026-01-31.
- Source of truth = Medallia (Responses export); the LTR Tracker is a copy. Medallia Analytics drivers are top-2-box %.
- The people who do the visits are "RedVest Associates". Never call them "techs" or "technicians".
- HomeCare+ is a MyLowe's Rewards subscription; members book in-home service visits.

FACTS FOR FW[__] ([Sat date]–[Fri date])
Paste from the app. Leave a line blank if you don't have it; do not invent it.
- Week LTR: [__]% on [__] surveys | prior week: [__]% on [__] | FY-to-date: [__]% on [__]
- Detractors: [__] total, [__] scored 0–6, [__] scored 7–8 | allowance: [__]
- Points of LTR lost by cause (Insights › LTR points per cause): [cause: pts, cause: pts, ...]
- Medallia drivers this week vs last (top-2 box): [driver: this / last, ...]
- Regions/divisions (10+ surveys) with LTR and n: [...]
- Store concentration (Insights): [e.g., "2 stores account for 3 of 8 detractors"]
- Follow-up-needed visits vs the rest (Insights): [__]% vs [__]%
- Appointment signals (Insights): [auto-cancels, call-first list, confirmations, etc.]
- Calendar/context: [holiday, weather, short week, staffing, system issue]
- Top redacted promoter comments (3–5): [...]
- Top redacted detractor comments with cause (3–5): [...]
- Follow-up status of detractors (Detractors screen): [__ contacted, __ documented, __ missing]
- Outlook for next week (Insights › outlook): [chance to finish ≥93, range]

HOW TO FIND THE STORY
1. Pick the ONE headline that matters most to a senior leader. Use this order of preference:
   a. Goal result plus the reason (e.g., "Back above 93 on a short holiday week, led by scheduling").
   b. A change that is real and not noise. With fewer than about 150 surveys, a move of 1–2 points can be chance:
      say "held" or "steady" unless the change is larger than the allowance math suggests.
   c. A risk building under a good number (e.g., lukewarm 7–8s rising, one driver slipping two weeks in a row).
2. Explain WHY with no more than three drivers. Each must be backed by a number in the facts block.
   Prefer cause-level points lost and Medallia drivers over single comments.
3. Tie each finding to the team that owns it (Store Ops, Field Support, Scheduling/Technology, RedVest Associates,
   Marketing/Membership). Skip a team when there's no evidence.
4. End with 1–3 actions: owner + action + by when. Each must follow from a finding.
5. Put good news first, but never hide a risk. If the week hit 93 because the survey count was small, say so.

SLIDE LAYOUT (16:9, one slide)
- Kicker line (small): "HomeCare+ LTR · FW[__] ([dates])" plus the week's context word, e.g., "Thanksgiving week".
- Headline (one sentence, max 18 words): the answer, not a topic. Include the LTR number and the direction.
- KPI strip (4 tiles): Week LTR vs 93 | change vs prior week | detractors used vs allowance | FY-to-date.
  Green = at or above 93, red = below. Show n under every percentage.
- Left panel, chart: the last 8–13 weeks of LTR as a line with the 93 goal line; label only the current week and
  the lowest week. OR a points-lost bar by cause if the "why" is the bigger story. Choose one, never both.
- Right panel, "Why": three bullets, each = bold claim + one number. Optional mini-bar of the Medallia drivers
  (this week vs last).
- Bottom band, three boxes: "What worked" | "Watch" | "Next step (owner)".
- Footer (8 pt): sources and definitions ("LTR = 9–10 ÷ valid 0–10; 0–8 detractors; Medallia Responses export;
  Medallia Analytics drivers; HomeCare+ appointment export").

WRITING RULES
- Plain words, active voice, present tense. No jargon like "leveraged", "synergies" or "headwinds".
- Every percentage gets its n. Use "pts" for percentage-point changes ("+1.8 pts"), not "%".
- No customer names, ever. RedVest Associate first names only when praising them, and only if the comment names them.
- Quote at most ONE short comment (≤ 15 words), redacted, in quotation marks.
- Never state a number that isn't in the facts block. If a needed fact is missing, write [MISSING: what] instead.
- Max ~70 words on the slide outside the chart and tiles.

OUTPUT (in this order)
1. SLIDE TEXT: every text element labeled by its position (Kicker, Headline, KPI tiles, Chart title + what to plot,
   Why bullets, the three bottom boxes, Footer).
2. CHART SPEC: chart type, series, axis range (start the y-axis near the data, e.g., 85–100, and say so),
   goal line, labels.
3. TALK TRACK: 45–60 seconds, spoken style, 110–140 words, opening with the headline.
4. BACK POCKET: 3 likely leadership questions, each with a one-line answer from the facts.
5. CHECKS: list each number you used and the fact line it came from; flag anything that looks inconsistent
   (e.g., detractors > allowance but LTR ≥ 93).
```

---

## Where each fact comes from in the app

| Fact | App screen |
|---|---|
| Week, prior week and FY-to-date LTR, n | LTR Slide (JSON snapshot) or Command Center |
| Detractors, 0–6 / 7–8, allowance | Detractors (week box) · LTR Slide with "Show allowance" |
| LTR points per cause, store concentration, follow-up-needed gap, outlook | Insights (use **Copy for WBR**) |
| Medallia drivers | Insights / LTR Slide (needs the Medallia Analytics export) |
| Regions | Regions screen |
| Redacted comments | Detractors and Voice of Customer (already redacted on import) |
| Appointment signals | Insights (needs the HomeCare+ appointment export) |
