import type { PublicDocument } from "../src/documents";

/** A proposal that uses every visual block (also for looking at the page and the PDF by hand). */
export const PROPOSAL_TEXT = `:::meta
Prepared for: Dr Ishita Kaul
Prepared by: ASR Media Pro
Service: End-to-end CAM funnel: low-ticket course, community and high-ticket upsell
Ad platform: Meta (Facebook and Instagram)
Market: India
:::

## Objective

ASR Media Pro will build and run a complete CAM funnel for Dr Ishita Kaul: a low-ticket course that sells profitably, a community that nurtures every buyer, and a high-ticket programme they upgrade into.

We handle everything end to end: the strategy, the course structure, the high-ticket offer, the funnel, the software, the automations, the sales frameworks and the Meta ads. Your only job is to record your own videos.

## How the funnel works

:::steps
### Meta ads
India only
### Low-ticket course
Sells in volume, target 2x ROAS
### Community + nurture
Weekly calls, emails and WhatsApp
### High-ticket programme {highlight}
Target 8%+ of buyers upgrade
^ EARLY: 1-to-1 sales calls
^ AT SCALE: 1-to-many selling
:::

Meta ads sell an affordable course in volume. Every buyer joins your community, where weekly calls and automated nurture build trust. The most committed members then upgrade to your high-ticket programme.

## Performance targets

:::stats
### 2x+ | ROAS on the low-ticket course
Minimum target return on Meta ad spend for front-end course sales.
### 8%+ | Upsell into high ticket
Estimated minimum share of course buyers who upgrade to the high-ticket programme.
^ We plan, build and optimise the funnel around both targets.
:::

## Scope of work

The engagement covers nine workstreams, from offer strategy to live campaigns and weekly reporting.

:::scope
### Offer and low-ticket strategy
- Position your expertise and define the audience and niche
- Structure and price the low-ticket course so it generates a high volume of sales
- Set the messaging and angles for the funnel and ads
### Course outline and curriculum
- Full course outline: modules, lessons and learning outcomes
- Curriculum structure that delivers quick wins and leads naturally to the high-ticket programme
- Bonuses and supporting material planned into the course
### High-ticket offer
- Create your high-ticket programme from scratch, or
- If you already have one, modify and optimise it for higher conversions
### Funnel build
- Sales page, checkout and thank-you pages
- Course hosted on the platform's built-in course portal
### Automations and nurture
- Automated email and WhatsApp sequences for buyers and non-buyers
- Booking, reminders and follow-up workflows for high-ticket calls
### Weekly reporting
- A performance report every week, shared on the dedicated WhatsApp group
:::

## Two ways we sell the high-ticket programme

The selling method changes as the community grows, so you always use the mode that converts best for your current size.

:::cards
### Stage 1 · New community | One-to-one sales calls
- Used while the community is small
- Qualified members book a call with you
- You close using our high-ticket sales script
### Stage 2 · Growing community | One-to-many selling
- Used once membership reaches hundreds and thousands
- One live session sells to many members at once
- Run with our one-to-many selling framework and script
:::

## Your all-in-one platform

We provide and fully set up our all-in-one, AI-powered business platform, so the entire funnel runs from one place.

:::grid
### Funnels and pages
Sales pages, checkout and thank-you pages
### Course portal (LMS)
Hosts your course and tracks progress
### Community
Members' space for posts, discussions and calls
### CRM and lead management
Every lead and buyer tracked in one pipeline
### Email and WhatsApp
Automated messages, broadcasts and reminders
### Automations and AI
Workflows and AI tools that run the follow-up for you
:::

## What we need from you

- **Record your own videos:** course lessons, video ads and any other recordings in the plan. We give you the scripts and frameworks for each.
- **Timely access:** to your Meta ad account, payment details and any brand assets we request.

## Timeline

:::callout
### 14 | working days to build and launch
Monday to Friday only; Saturdays and Sundays are not counted.
:::

The 14 days start once the first payment is received and the onboarding call is done.`;

const line = (name: string, unitPrice: number, description: string | null = null) => ({ productId: null, name, description, hsnSac: "9983", qty: 1, unitPrice, rate: 18, amount: unitPrice, cgst: 0, sgst: 0, igst: Math.round(unitPrice * 0.18), total: Math.round(unitPrice * 1.18) });

export function proposalSample(over: Partial<PublicDocument> = {}): PublicDocument {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "proposal",
    number: "PRO-12",
    title: "CAM Funnel Proposal",
    subtitle: "for Dr Ishita Kaul",
    style: "editorial",
    accentColor: "#d45b43",
    headerLocation: "Mumbai",
    status: "sent",
    client: { name: "Dr Ishita Kaul", email: "ishita@example.com", phone: "+91 98765 43210", address: "12 Lake Road, Pune", stateCode: "27" },
    seller: { businessName: "ASR Media Pro", legalName: null, gstin: "27ABCDE1234F1Z5", address: "Andheri West, Mumbai", stateCode: "27", logoUrl: "https://files.example.com/logo.png", signatureUrl: "https://files.example.com/sign.png", stampUrl: "https://files.example.com/stamp.png", signerName: "Arhaan Srivastv" },
    gstMode: "gst",
    placeOfSupply: "27",
    currency: "INR",
    lines: [line("CAM funnel build", 15000000, "Strategy, course structure, funnel, automations and launch"), line("Meta ads management", 4500000, "Per month")],
    subtotal: 19500000,
    cgst: 0,
    sgst: 0,
    igst: 3510000,
    total: 23010000,
    issueDate: "2026-12-10",
    dueDate: "2026-12-24",
    body: PROPOSAL_TEXT,
    notes: null,
    terms: "- 50% to start, the rest at launch\n- Ad spend is paid to Meta directly",
    requiresSignature: true,
    paymentLink: false,
    payOnline: false,
    recurring: null,
    paymentMethod: null,
    signerName: null,
    signature: null,
    respondedAt: null,
    declineReason: null,
    paidAt: null,
    amountPaid: 0,
    dueNow: 0,
    schedule: null,
    signing: null,
    fields: [],
    fieldValues: {},
    business: "ASR Media Pro",
    bank: null,
    ...over,
  };
}
