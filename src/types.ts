export type PersonaName = 'auditor'|'red-team'|'pragmatist'
export type Severity = 'critical'|'warning'|'info'
export type Ruling = 'confirmed'|'refuted'|'unproven'
/** How likely real use of the code is to reach a confirmed defect. */
export type Likelihood = 'likely'|'rare'|'contrived'
export type PersonaVerdict = 'approve'|'conditional'|'reject'
export type Mode = 'diff'|'full'
export type InputKind = 'inline'|'manifest'

/**
 * Keys the CLI injects into every report's frontmatter.
 */
export interface Bookkeeping {
    iteration:number;
    budget:number;
    re:string|null;
    scope:string;
    mode:Mode;
}

export interface FindingFrontmatter {
    id:string;
    severity:Severity;
    title:string;
    file:string;
    line:number;
}

export interface PersonaReportFrontmatter extends Bookkeeping {
    persona:PersonaName;
    verdict:PersonaVerdict;
    findings:FindingFrontmatter[];
    defended:string[];
    withdrawn:string[];
}

export interface VerifierRuling {
    ruling:Ruling;
    severity?:Severity;
    /** Set on every `confirmed` ruling a verifier report gives. */
    likelihood?:Likelihood;
}

export interface VerifierReportFrontmatter extends Bookkeeping {
    rulings:Record<string, VerifierRuling>;
    disputed?:number;
}
