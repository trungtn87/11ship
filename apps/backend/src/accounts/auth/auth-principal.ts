export interface AuthPrincipal {
  readonly userId: string;
  readonly sessionId: string;
  readonly activeRole: string | null;
  readonly phoneNormalized: string;
  readonly platform?: string;
  readonly app?: string;
  readonly authMethod?: string;
}

export interface AuthenticatedRequest {
  requestId?: string;
  headers: Record<string, string | string[] | undefined>;
  auth?: AuthPrincipal;
  method?: string;
  originalUrl?: string;
  rawBody?: Buffer;
}

export function actorOf(principal: AuthPrincipal): { readonly userId: string; readonly sessionId: string } {
  return { userId: principal.userId, sessionId: principal.sessionId };
}
