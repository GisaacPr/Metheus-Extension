/** Hosts are matched whole (with port): an unanchored pattern would also match `evil-netflix.com.attacker.io`. */
export const hostMatchesPage = (hostPattern: string, host: string): boolean => {
    try {
        return new RegExp(`^(?:${hostPattern})$`).test(host);
    } catch {
        return false;
    }
};
