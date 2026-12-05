// Pigment-model parameter sets. Each species is a parameter point of ONE equation form, so a
// future species lands as data. Only Oliva porphyria is sourced today (owner, 2026-12-05:
// Oliva only; Drift waits for a source that shares this form).

export interface SpeciesParams {
  DA: number
  RA: number
  SA: number
  DB: number
  RB: number
  SB: number
  RC: number
}

export interface SpeciesDef {
  id: string
  label: string
  /** Activator + inhibitor + global hormone, Meinhardt & Klingler 1987. */
  equation: 'oliva-hormone'
  source: string
  params: SpeciesParams
}

export const OLIVA: SpeciesDef = {
  id: 'oliva',
  label: 'Oliva porphyria',
  equation: 'oliva-hormone',
  source:
    'https://www.bio.mpg.de/270405/a-simple-basic-program-to-simulate-the-patterns-on-oliva-porphyria',
  params: { DA: 0.015, RA: 0.1, SA: 0.25, DB: 0, RB: 0.014, SB: 0.1, RC: 0.1 },
}

export const SPECIES: readonly SpeciesDef[] = [OLIVA]
