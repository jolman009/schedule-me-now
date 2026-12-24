/**
 * Details shown on the Terms of service and Privacy notice pages (/terms, /privacy).
 *
 * The owner fills these in and reviews the page text before the pages count as live.
 * While any required detail is empty, both pages show a "Draft" notice at the top and
 * the empty details appear as [brackets]. A lawyer's review is recommended: the text is a
 * plain-language starting point, not legal advice.
 */
export const LEGAL = {
  /** The person or company that runs Schedule Me Now, e.g. "Jane Doe" or "Acme Software LLC". */
  operator: 'Joel Guzman',
  /** Where people send privacy questions and deletion requests. */
  contactEmail: 'jolmanpress@gmail.com',
  /** Optional postal address, shown under the contact email when set. */
  postalAddress: '',
  /** Whose law governs the terms, e.g. "the State of Texas, USA". */
  governingLaw: 'the State of Texas, USA',
  /** Where the database and hosting are, e.g. "the United States". Check the Supabase project's region. */
  dataLocation: 'the United States (East US, Virginia)',
  /** The date this version takes effect, written out, e.g. "January 5, 2027". */
  effectiveDate: 'December 24, 2026',
};

/** True once every required detail is filled in. */
export const legalReady = Boolean(
  LEGAL.operator && LEGAL.contactEmail && LEGAL.governingLaw && LEGAL.dataLocation && LEGAL.effectiveDate,
);

/** A detail, or a [placeholder] naming what's missing. */
export function detail(key: keyof typeof LEGAL, placeholder: string): string {
  return LEGAL[key] || `[${placeholder}]`;
}
