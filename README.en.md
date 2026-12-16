# CheersAI Note

[简体中文](README.md) · **English**

A local-first notebook for meetings, interviews and classes. Follow the live transcript, ask a better follow-up question, then replay the exact passage before turning the conversation into Markdown notes.

[Download for Mac or Windows](https://github.com/fyp1984/CheersAI-Note/releases/tag/v1.0.2-rc.21) · [Component downloads](https://sso.cheersai.cloud/static/note/rc18/components.html?v=21) · [First-run guide in Chinese](docs/FIRST-RUN.md)

## Three core capabilities

### 1. Offline recording and transcription

Once the speech pack is installed, **record, transcribe and replay audio offline** without signing in or configuring a language model. Use the microphone for interviews, system audio for a lecture, or both for a call. The transcript adds punctuation and scrolls as speech arrives. Scroll up to pause automatic scrolling.

### 2. Encryption and data leak prevention

Note encrypts recordings and playback indexes with **AES-256-GCM**. The operating system’s credential store protects the key. Audio stays on your device. Before an external model receives text, Note uses CheersAI Vault to redact it and checks the result. If redaction fails or a recognized original value remains in the output, Note blocks the request.

**Know what is protected.** Markdown, drafts and exported WAV files are plaintext. A remote Vault receives the original text. Redaction can miss sensitive information. For confidential work, use local rules and a folder outside cloud sync. [See how data moves](#how-data-moves)

### 3. Live note assistance and follow-up questions

While the conversation is still underway, turn confirmed transcript passages into checklists, topic notes, questions or a summary. Copilot looks for missing evidence, unstated assumptions and potential counterexamples. Add a suggestion to the transcript as a pending question. The next part of the conversation appears beneath it.

> **Speaker** — “After the pilot, the error rate fell from 5% to 2%.”
>
> **Follow-up** — “How did the sample change between the two measurements?”
>
> **Probe further** — “What evidence rules out lower traffic as the cause?”

This example illustrates the workflow. Suggestions depend on the transcript, skill, selected references and model.

## From audio to actionable notes

| Goal | What to do |
| --- | --- |
| Replay a recording | Seek, change speed or switch between microphone, system audio and the mix. Open Audio tools to review segments, split the timeline or export WAV. |
| Jump from text to audio | Click a linked sentence to replay the matching passage. With the optional alignment runtime and model, select individual words where timing is available. Sentence playback remains available otherwise. |
| Build a checklist around a question | Choose **Checklist** to organize quotes under decisions, actions and open issues. Aligned labels and bold dates, owners or status words make the list easy to scan. |
| Organize topic notes | Choose **Generate notes** to group progress, evidence and next steps by topic while preserving conditions and disagreements. |
| Ask a follow-up | Choose **Ask**. Inspect the quote, add a question with the plus button or dismiss it. Optionally include background for this note and selected passages from a reference library. |
| Summarize the full text | Choose **Summary** for conclusions, key facts and unresolved issues. Check dates, figures and negations before sharing. |
| Edit and file notes | Switch between transcript, source, split and preview views. Fold sections from the outline. Right-click to correct text, highlight a passage or add a sensitive term. Preview the destination in Better Notes before moving a file. |

**Example checklist — What still needs confirmation before launch?**

- **Decision** — Submit the load test report on Friday.
- **Action** — The **QA team** will review the failed samples on Thursday.
- **Open issue** — The project budget is **unconfirmed**, pending finance review.

[Better Notes](skills/better-notes/README.md) handles file naming and archiving. A separate [topic notes skill](skills/topic-notes/SKILL.md) writes the content. You can open local Markdown in Obsidian. Signing in does not sync your notes.

## First recording

1. **Install Note.** Choose Mac Apple Silicon or Windows x64 on the [rc21 release page](https://github.com/fyp1984/CheersAI-Note/releases/tag/v1.0.2-rc.21) and verify the SHA-256 checksum. The Mac build is ad hoc signed and not notarized. The Windows installer is unsigned. Follow your organization’s software policy.
2. **Check storage.** Open Getting started → Check folders. Notes default to `CheersAI Note` under Documents. Recordings default to `assets/recordings` inside the notes folder. Check whether your system syncs Documents to the cloud.
3. **Install the offline speech pack.** Download the [base speech pack](https://sso.cheersai.cloud/static/note/rc18/speech-v1.zip), verify its checksum against the [component page](https://sso.cheersai.cloud/static/note/rc18/components.html?v=21) and extract it. In Settings → Core plugins, select the parent folder of `models`. Sentence refinement, word alignment and speaker identification require additional components.
4. **Make a short test recording.** Create and save a note. Obtain consent, test the input and grant the required audio permissions. Record ten seconds, stop and save, then click a sentence to check playback.
5. **Choose how Note assists you.** Select local rules or an online model in Settings → AI & model. For online generation, check Vault in Security. In Skills, select, edit, import or restore a skill for each task.

## How data moves

| Mode | Processing and limits |
| --- | --- |
| Offline recording and local rules | Speech recognition runs on your device. Local rules extract sentences, classify items and suggest questions without using external inference or model tokens. |
| Online models | Vault processes source text and selected references first. Only redacted text that passes validation goes to the model. Note can reuse valid encrypted redaction results. Model and Vault settings are independent. The AI activity log shows model, skill, latency and token usage when reported. |
| Sensitive terms | Terms added from the editor are encrypted locally. Check the destination before pushing them to Vault. Disable or remove remote rules in the same Vault instance’s sensitive terms library. |
| Service boundaries | Prefer local Vault. For remote use, choose a trusted private HTTPS gateway and restrict access and log retention. LAN Ollama over HTTP is unencrypted. The Mac test package includes a Vault runtime. Windows needs a compatible service. |
| Sign-in and feedback | WeChat and GitHub sign-in are optional. Submit feedback sends only your message and a random ID. In rc21, submissions are queued and email delivery is disabled. Omit sensitive details. |

**Long recordings and backups.** New audio is encrypted in 10-second chunks. Pausing or stopping flushes the last chunk. Opening a note loads the index first. Playback reads five-second windows and prefetches the next one. After an interruption, committed chunks can be recovered, though recent audio and transcript text may be missing. Older recordings may require full-track decryption and extra cache space on first playback. Back up the complete notes folder, hidden indexes and custom recording folders before upgrading. Keep the keys on the original device.

## Development and verification

Install stable Rust, Node.js 22, pnpm 10, Python 3 and the Tauri build dependencies for your platform. Run from the repository root.

```bash
bash scripts/dev.sh        # Install dependencies, fetch and verify speech assets, run the desktop app
bash scripts/check.sh      # Run local checks and tests
pnpm dev                   # Preview the interface with mocked desktop APIs
```

Browser previews cannot verify hardware capture, credential storage or native playback. [Long-recording test scope](docs/RC19.md) · [Speech fixtures](tests/qa_voice/README.md) · [Contributing](CONTRIBUTING.md) · [Security reports](SECURITY.md) · [Apache-2.0 license](LICENSE)

Speech models and third-party components have separate licenses. See the [model manifest](models/manifest.json).
