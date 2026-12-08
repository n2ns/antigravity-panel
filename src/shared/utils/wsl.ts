import * as fs from 'fs';

/**
 * Detects if the current environment is WSL.
 * @param platformOverride Optional platform string for testing
 * @param versionReader Optional function to read /proc/version for testing
 */
export function isWsl(
    platformOverride?: string,
    versionReader?: () => string
): boolean {
    const platform = platformOverride || process.platform;
    if (platform !== 'linux') {
        return false;
    }
    try {
        const reader = versionReader || (() => fs.readFileSync('/proc/version', 'utf8'));
        const version = reader().toLowerCase();
        return version.includes('microsoft') || version.includes('wsl');
    } catch {
        return false;
    }
}

/**
 * Strictly parses a dotted-decimal IPv4 address, rejecting leading zeros
 * (which OS resolvers treat as octal, e.g. 010.0.0.1 -> 8.0.0.1).
 */
export function parseStrictIpv4(ip: string): [number, number, number, number] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) {
        return null;
    }
    const octets: number[] = [];
    for (const p of parts) {
        if (!/^(?:0|[1-9]\d{0,2})$/.test(p)) {
            return null;
        }
        const n = Number(p);
        if (n < 0 || n > 255) {
            return null;
        }
        octets.push(n);
    }
    return [octets[0], octets[1], octets[2], octets[3]];
}

/**
 * Returns true only for valid RFC 1918 private IPv4 addresses (10/8, 172.16/12, 192.168/16).
 * Prevents probing custom public DNS servers (e.g. 1.1.1.1, 8.8.8.8) with local CSRF tokens.
 */
export function isPrivateIpv4(ip: string): boolean {
    const octets = parseStrictIpv4(ip);
    if (!octets) {
        return false;
    }
    const [a, b] = octets;
    return a === 10
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168);
}

/**
 * Parses /etc/resolv.conf to find the Windows host IP (nameserver).
 * This is used in NAT mode to reach services on the host.
 * @param resolvReader Optional function to read /etc/resolv.conf for testing
 */
export function getWslHostIp(resolvReader?: () => string): string | null {
    try {
        const reader = resolvReader || (() => fs.readFileSync('/etc/resolv.conf', 'utf8'));
        const resolvConf = reader();
        const match = resolvConf.match(/^nameserver\s+([0-9.]+)/m);
        const nameserver = match ? match[1] : null;

        // 10.255.255.254 is the DNS resolver address in WSL2 Mirrored Networking Mode,
        // NOT a valid Host IP for connecting to Windows services.
        // In mirrored mode, 127.0.0.1 directly routes to the Windows loopback adapter.
        // See: https://learn.microsoft.com/en-us/windows/wsl/networking#mirrored-mode-networking
        if (!nameserver || nameserver === '10.255.255.254' || !isPrivateIpv4(nameserver)) {
            return null;
        }

        return nameserver;
    } catch {
        return null;
    }
}
