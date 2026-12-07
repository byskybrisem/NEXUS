# Security policy

Never include secrets, transcripts, private workspace data or live access keys in public issues. Use GitHub's private vulnerability reporting if enabled; otherwise contact the maintainer privately through a channel you trust before publishing details. Include a minimal reproduction using synthetic data.

NEXUS is designed for user-owned projects and self-hosted instances. Viewing and ingestion keys must be distinct. Review hooks before approving them; file names and relationships may still be sensitive even when file contents are omitted. Use HTTPS outside loopback. Demo mode is an explicitly synthetic browser replay, not a gateway to the private telemetry API.

The project has automated validation but has not undergone an independent security audit.
