/**
 * The rules a player name must meet, for new accounts and renames alike.
 * Returns the reason it is refused, or null when it is fine.
 *
 * No whitespace, so nobody can call themselves "Gast 17" and speak in chat as
 * that guest; "Gast17" and names starting with guest_ are refused for the same reason.
 * The database's own CHECK (4–15 characters) stays as the last line.
 */
export function usernameProblem(name: string): string | null {
  if (name.length < 4 || name.length > 15) return "Der Name muss zwischen 4 und 15 Zeichen lang sein.";
  if (/\s/.test(name)) return "Der Name darf keine Leerzeichen enthalten.";
  if (/^(guest_|gast\s*\d)/i.test(name)) return "Dieser Name ist nicht erlaubt.";
  return null;
}
