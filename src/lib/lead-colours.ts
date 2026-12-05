// Shared by the lead report's server page and its client charts; a value
// exported from a client file can't be read on the server.

/**
 * One colour per person, kept the same across both charts and the cards above
 * them, so a glance from a bar to a name needs no legend lookup.
 */
export const PERSON_COLOURS = ["var(--chart-1)", "var(--chart-4)", "oklch(0.7 0.15 320)", "var(--chart-2)", "var(--chart-3)"];

/**
 * Outcome colours run from good to bad, then grey for untouched, so each
 * person's bar reads left to right as "what came of it" and ends on what is
 * still waiting.
 */
export const STATE_COLOURS: Record<string, string> = {
  converted: "var(--chart-3)",
  booked_trial: "var(--chart-2)",
  interested_later: "var(--chart-1)",
  no_answer: "color-mix(in oklch, var(--muted-foreground) 70%, transparent)",
  declined: "var(--chart-5)",
  not_contacted: "color-mix(in oklch, var(--muted-foreground) 22%, transparent)",
};
