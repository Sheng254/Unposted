/**
 * When a recipient's name is added, turn a generic greeting ("Hi,", "Hi Wise team,", "Hi there,")
 * into a personal one ("Hi Daniel,"). Leaves greetings the user wrote themselves alone.
 */
export function personalizeGreeting(body: string, recipientName: string): string {
  const first = recipientName.trim().split(/\s+/)[0];
  if (!first) return body;
  return body.replace(/^(\s*)(?:hi|hello|hey)(?:\s+there|\s+[^,\n]{1,40}\s+team)?,[ \t]*(?=\n|$)/i, `$1Hi ${first},`);
}
