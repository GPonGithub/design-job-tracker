# Approved Keyword List

This is the source of truth for what jobs the design-job-tracker treats as relevant. The lists here drive `src/lib/scraper/keywords.ts` (the regex pre-filter) and the system prompt in `src/lib/scraper/llmFilter.ts` (the LLM second-pass).

**To update**: edit this file, then re-run the regex/prompt rebuild (or just edit the two code files in lockstep — they're short).

Approved 2026-04-27 by user.

## INCLUDE — design craft (core)

- UX designer
- UI designer
- UX/UI designer
- interaction designer
- IxD designer
- experience designer
- experiential designer
- exhibition designer
- exhibit designer
- environmental designer
- spatial designer
- media designer
- interactive designer
- digital designer
- multimedia designer
- visual designer
- motion designer
- graphic designer
- communications designer
- service designer
- content designer

## INCLUDE — creative technology

- creative developer
- interactive developer
- exhibit developer
- interactive engineer
- technical artist
- prototyper
- front-end developer (creative)

## INCLUDE — immersive

- immersive designer
- immersive media designer

## INCLUDE — producer (creative track only)

- creative producer
- experience producer
- interactive producer
- digital producer
- content producer

## INCLUDE — leadership

- design director
- creative director
- art director
- associate creative director
- studio director
- head of design
- head of experience
- head of [craft]    ← expanded in code: head of creative, head of interactive, head of brand, head of digital, head of motion
- design manager
- design lead
- principal designer
- staff designer
- group creative director
- director of [craft]    ← expanded in code: director of design, director of experience, director of creative, director of interactive

## INCLUDE — seniority qualifiers (combine with any title above)

junior · associate · assistant · mid · senior · lead · principal · staff · head of · director of

All levels are in scope (per user's choice). The regex doesn't filter on seniority; the LLM rationale annotates it.

## EXCLUDE — explicitly not relevant

- sales designer
- business development
- account executive / account manager
- marketing manager / marketing designer
- HR / People Operations / Talent Acquisition
- admin / receptionist / office manager
- finance / accountant / bookkeeper
- operations manager
- project manager (when not creative-producer flavored)
- fabricator
- shop technician
- production manager (fabrication-shop sense)
- exhibit production manager
- welder / metalworker / carpenter
- CGI artist (advertising sense)
- architect (without "experience" / "experiential" qualifier)
- graphic designer (when role is print-collateral / marketing-only — this is ambiguous; LLM disambiguates)
- sales engineer
- solutions architect

## Notes on edge cases

- **graphic designer** appears in both INCLUDE and EXCLUDE because context decides. Local Projects / Bluecadet posts mean exhibition graphics (relevant); Rockwell Group's marketing team means brand collateral (not relevant). The regex passes it through; the LLM disambiguates per posting.
- **architect** is similarly ambiguous: "experiential architect" at MediaMonks = relevant, "junior architect" at Rockwell = not. Same approach.
- **associate** as a seniority qualifier: at most firms it means junior; at Pentagram-style firms "Associate Partner" means senior leadership. The LLM prompt calls this out.
- **project manager** is excluded by default but the LLM is told to rescue creative-producer-flavored variants ("Senior Project Manager, Interactive" → relevant; "Project Manager, Operations" → not).
