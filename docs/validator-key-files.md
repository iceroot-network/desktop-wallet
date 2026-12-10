# Validator key files

Registering as a validator makes two new keys on your computer, the **consensus key** (signs blocks and attestations) and the **node key** (names your relay on the network), and saves each in its own encrypted key file. The files are the ones the Heartwood node opens: version 1 of the key file format of Heartwood Core (`docs/keystore-format.md`, 146 bytes, Argon2id at 256 MiB and 3 passes, XChaCha20-Poly1305), sealed under the passphrase you type. The wallet works on Linux, macOS and Windows.

## Where the files go

`iceroot-validator-keys` in your home folder, one file per key, named after the validator name you chose:

| System | Folder |
| --- | --- |
| Linux, macOS | `~/iceroot-validator-keys` |
| Windows | `%USERPROFILE%\iceroot-validator-keys` (`C:\Users\<you>\iceroot-validator-keys`) |

Files: `<name>-consensus.key` and `<name>-node.key`.

## What the wallet checks before it signs

1. The keys are made in native memory and nothing is written while you review the registration.
2. When you confirm, both files are written, each under a temporary name beside its target and then put in place without replacing anything. A file that is already there is never overwritten: the registration stops and tells you where it is.
3. Each file is read again, must be a regular file of exactly 146 bytes that only you can reach, is opened with the passphrase, and its key id and public key must be the ones you were shown.
4. Only then is the registration signed and sent. If anything fails, the files this step wrote are removed and nothing is sent.

## Who can reach the files

**Linux and macOS.** The folder is mode `0700`, each file `0600`.

**Windows.** Windows has no file mode, so the wallet writes an explicit access list into the folder and into each file at the moment it is created (the file never exists with another list):

| | |
| --- | --- |
| Owner | your user account's SID (not the Administrators group, which an elevated program would otherwise be made the owner by default) |
| Inheritance | **protected**: nothing is inherited from the parent folder |
| Entries | **one** access-allowed entry: `FILE_ALL_ACCESS` (`(F)`) for your SID; on the folder it is also inherited by what is made inside (`(OI)(CI)(F)`) |
| Not listed | `Everyone`, `Users`, `Authenticated Users`, `Administrators`, `SYSTEM` |

`icacls "%USERPROFILE%\iceroot-validator-keys\alder-node.key"` shows `<computer>\<you>:(F)` and nothing else. As on any Windows system, an administrator can take ownership of a file and `SYSTEM` can use its backup privilege: no access list removes that, so the passphrase is what protects the key from them. The wallet reads the list back from the open file and refuses to count a file as saved unless its owner is you and its list is exactly the one entry.

In memory, the passphrase and the keys are wiped when the registration ends or the wallet locks. On Windows they are held in ordinary memory that is wiped but not locked out of the paging file (the node's own memory locking uses Linux calls).

## Copying the files to your node hosts

The Heartwood node runs on Linux. Copy the consensus file to the forger host and the node file to the relay host; the wallet shows the commands with your file names after the registration is sent.

On Windows the commands use the `ssh` and `scp` of Windows' own OpenSSH client (in PowerShell or the command prompt):

```
ssh <user>@<forger-host> "mkdir -p -m 700 ~/.config/heartwood/<network>"
scp "C:\Users\<you>\iceroot-validator-keys\<name>-consensus.key" <user>@<forger-host>:.config/heartwood/<network>/<name>-consensus.key
ssh <user>@<forger-host> "chmod 600 ~/.config/heartwood/<network>/<name>-consensus.key"
```

and the same for the node file to the relay host. The node refuses a key file that others can read, so the mode is set on the host. Keep the files and the passphrase private: anyone who has both can act as your validator.
