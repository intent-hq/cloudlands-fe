import { describe, expect, it } from 'vitest';
import { unixInstallCommand, windowsInstallCommand } from './install-lines';

describe('machine-setup install commands', () => {
  it('passes INTENTD_DAEMON_MODE=full when installing a host so an existing runner promotes to host', () => {
    const unix = unixInstallCommand('backend');
    expect(unix).toContain('INTENTD_INSTALL_SERVICE=1');
    expect(unix).toContain('INTENTD_DAEMON_MODE=full');
    expect(unix).toContain('INTENTD_PAIR=1');

    const win = windowsInstallCommand('backend');
    expect(win).toContain("$env:INTENTD_INSTALL_SERVICE='1'");
    expect(win).toContain("$env:INTENTD_DAEMON_MODE='full'");
    expect(win).toContain("$env:INTENTD_PAIR='1'");
  });

  it('passes INTENTD_DAEMON_MODE=node when installing a runner', () => {
    const unix = unixInstallCommand('node');
    expect(unix).toContain('INTENTD_INSTALL_SERVICE=1');
    expect(unix).toContain('INTENTD_DAEMON_MODE=node');
    expect(unix).not.toContain('INTENTD_PAIR=1');

    const win = windowsInstallCommand('node');
    expect(win).toContain("$env:INTENTD_INSTALL_SERVICE='1'");
    expect(win).toContain("$env:INTENTD_DAEMON_MODE='node'");
    expect(win).not.toContain("$env:INTENTD_PAIR='1'");
  });
});
