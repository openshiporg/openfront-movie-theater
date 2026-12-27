/**
 * MCP OAuth settings for this repo: the only file in mcp-oauth/ that differs
 * between family members. No env vars of its own.
 */

/** Shown as "Connect ChatGPT to …"; null uses the request host. */
export async function siteDisplayName(_context: any): Promise<string | null> {
  return null
}

/** Whether people without an account may create one on the consent screen (must match User create access). */
export function allowAccountCreation(): boolean {
  return process.env.PUBLIC_SIGNUPS_ALLOWED === 'true'
}

/** Staff are people whose role opens the dashboard. */
export function isStaffSession(session: any): boolean {
  return session?.data?.role?.canAccessDashboard === true
}

export function roleLabel(session: any): string {
  return session?.data?.role?.name || (isStaffSession(session) ? 'Staff' : 'Member')
}

/** Describe the grant, not a snapshot of today's role. Permissions can change. */
export function capabilityLines(_session: any, canWrite: boolean): string[] {
  const lines = [
    'Read your name and email, plus role definitions and permissions. If your permissions allow, the app can also read other people’s account details, app registrations and grant records.',
  ]
  if (canWrite) {
    lines.push(
      'If you allow changes, the app can edit your profile name and create accounts where public sign-up or your permission to manage people allows it.',
      'With changes enabled and the necessary permissions, it can edit other accounts, delete accounts including yours, assign roles, and create, edit or delete roles and permissions.'
    )
  } else {
    lines.push('This grant is read-only. It does not allow changes through the API or affect earlier grants.')
  }
  lines.push('The app cannot use this connection to publish screenings or access the seat operations desk.')
  return lines
}
