# TicketRush — Design Direction

Warm editorial ticket-booth feel. Indonesian-language UI. NOT blue/purple, NOT glassmorphism, NOT dark-default.

## Identity
Ticketing platform: event discovery, virtual waiting room, seat selection, e-tickets. Visual language: printed event poster / ticket booth, warm paper tones with terracotta ink accents.

## Palette

| Role | Hex | Use |
| --- | --- | --- |
| Background | `#FAF7F2` | Warm off-white page base |
| Ink (text) | `#1C1917` | stone-900, body & headings |
| Primary | `#B4532A` | Deep terracotta/rust: buttons, links, primary actions |
| Accent | `#D97706` | Mustard/amber, live/urgent states only (countdown, admitted) |
| Success | `#15803D` | Status only |
| Danger | `#B91C1C` | Status only |
| Surface | `#FFFFFF` | Cards |
| Border | `#E7E5E4` | stone-200 separators |

Reason: warm paper + rust ink reads ticket-booth editorial, avoids the default blue/SaaS look.

## Typography
- Display (event titles, hero): `'Georgia', serif` stack.
- Body/UI: system sans stack.
Reason: editorial poster feel, zero webfont dependency.

## Radius
- Cards, inputs: `rounded-lg` (8px).
- Buttons: `rounded-md` (6px).
- NOT pill-shaped.
Reason: crisp printed-ticket edges, not chat-bubble softness.

## Shadows
Flat design, borders as separators. Shadow only on sticky CTA bar and modals.

## Motion
MOTION 1: hover states + countdown transitions only. No scroll-reveal, no loops.

## Dials
ENERGY 2 / RHYTHM 2 / MOTION 1.
