# Attachment E2E Checklist

Use this checklist after IM file and image permissions are granted.

## Cases

1. Send a PNG image to the bot.
2. Confirm the bridge downloads it to `profiles/<profile>/media`.
3. Confirm Codex receives the image path in `imagePaths`.
4. Send a small text file.
5. Confirm the bridge downloads it and includes its local path in the prompt.
6. Send multiple files and confirm all accepted paths are listed.
7. Send a file larger than `attachments.maxFileBytes` and confirm the run is rejected before Codex starts.
8. Send more than `attachments.maxCount` resources and confirm excess resources are rejected.
9. Send an unsupported resource type and confirm the prompt records the rejection reason.
10. Delete network/file permission and confirm the user receives a non-sensitive download error.

## Expected State

- Accepted attachments are profile-local.
- Rejected required attachments stop the run.
- Optional rejected attachments can still be described to Codex as rejected context.
- Media cache cleanup respects `attachments.cacheTtlMs`.
