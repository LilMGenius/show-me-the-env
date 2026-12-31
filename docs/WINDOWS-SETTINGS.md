# Windows settings

The `windowsSettings` list of a profile, part of [profile lists](./LISTS.md#windows-settings).

`windowsSettings` holds the names of the Windows settings below that are on. Start it with `agenv lists add windowsSettings`, which takes no item, and approve the preview. Every later save fills it from this machine. Until the profile names the list, a save reads none of these settings and changes nothing. When machines that share a profile hold different settings, `agenv save --preserve-list windowsSettings` keeps the names already there.

| Name | What load turns on | When it reads as on |
| --- | --- | --- |
| `Microsoft-Windows-Subsystem-Linux`, `VirtualMachinePlatform`, `Microsoft-Hyper-V-All`, `Containers-DisposableClientVM` (Windows Sandbox), `Containers` | The Windows optional feature of that name and the features it needs | `Win32_OptionalFeature` gives it `InstallState` 1 |
| `hypervisor-at-boot` | `bcdedit /set hypervisorlaunchtype auto` | The options Windows started with (`SystemStartOptions`) say `HYPERVISORLAUNCHTYPE=AUTO` and `Win32_ComputerSystem.HypervisorPresent` is true |
| `long-paths` | `LongPathsEnabled` = 1 under `HKLM\SYSTEM\CurrentControlSet\Control\FileSystem` | The value is 1 |
| `winget-tar` | `installBehavior.archiveExtractionMethod` = `tar` in the current user's winget `settings.json`, with every other key and comment kept | The key is `tar` |

Reading them needs no administrator rights. When one of the readings cannot be made, save leaves the whole list with `list windowsSettings left as it is: <reason>`, and load reports the list as unreadable with that reason.

Load plans each missing setting as its own change, so `--pick "windowsSettings long-paths"` and `--defer "windowsSettings hypervisor-at-boot"` work as for any list. The first one that needs administrator rights starts one elevated process with every such setting this load approved ([`src/platform/windows-settings.ps1`](../src/platform/windows-settings.ps1)), so the list shows one administrator prompt at most. `winget-tar` needs none. An approval given with another account is refused. A declined prompt fails those settings for this load, and the next load offers them again. When a load is cancelled while the elevated process runs, settings already handed to it can still be turned on, and the next preview shows which are.

Load never restarts Windows. Its last line names the settings that take effect after a restart. Each of them is kept under the registry key `HKLM\SOFTWARE\agenv-restart-pending`, which lives in memory only, so Windows drops it when it restarts. While a setting is named there, load plans no change for it, save keeps it, and load's list line says `waiting for a restart`. Load does not call the machine matching until that restart ([what a load says](LOAD-RESULT.md)). A program started before `long-paths` was turned on may not see it.

A setting this machine cannot take is no change, so no plan holds it. The machine does not match the profile while the list names it: load reports it under `check.unsupported` and exits 5. The list line says `not possible here` with the reason:

- The Windows edition does not have the feature, or Windows reports the feature as absent.
- No hypervisor is running and virtualization is turned off in the firmware. This holds back `VirtualMachinePlatform`, `Microsoft-Hyper-V-All`, `Containers-DisposableClientVM` and `hypervisor-at-boot`.
- The shell property `System.Volume.BitLockerProtection` of the system drive is anything but 2 (off). This holds back `hypervisor-at-boot` alone. Some machines answer 0, which has no documented meaning and counts as unreadable.
- winget has no settings folder for this user, which holds back `winget-tar`.

The WSL package belongs to the `wsl` pin under `tools`. An approved load installs a missing WSL with `wsl --install --no-distribution` and updates one older than the pin with `wsl --update`. Each runs in an elevated process of its own, so it can show a prompt beside the list's. Neither command takes a version, so the pin is the version to reach and a newer WSL meets it. agenv installs no distribution, never runs `wsl --shutdown` and never removes WSL ([`test/wsl.test.mjs`](../test/wsl.test.mjs)).

On macOS and Linux the list does nothing and a save keeps it as written. Developer Mode is not part of it.

[`test/windows-settings.test.mjs`](../test/windows-settings.test.mjs) checks these rules against a stand-in for Windows. The readings were also run on one Windows 11 Pro machine, build 26200, where every setting was already on. These points are unconfirmed:

- No load has turned these settings on through a real administrator prompt yet.
- Whether a shutdown with Fast Startup clears the pending restarts. Use Restart.
- What `wsl.exe` exits with when it needs a restart, so the version WSL reports afterwards decides whether the step worked. Whether `wsl --update` stops running distributions is also unconfirmed. Save work in them first.
- How BitLocker reacts to the boot change, which is why load makes it only when BitLocker reads as off.
- The winget settings location, `%LOCALAPPDATA%\Packages\Microsoft.DesktopAppInstaller_8wekyb3d8bbwe\LocalState\settings.json`, is the one found on that machine and was not checked against winget's documentation.
