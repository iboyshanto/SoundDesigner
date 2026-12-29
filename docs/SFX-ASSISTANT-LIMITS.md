# SFX Assistant: known limits (Phases 1 to 4)

Written 2026-12-29. Fix later; tick items off as they are done.

## Not yet confirmed in a real host

- [ ] **All hosts:** Phase 1 has only run against stand-in host objects, never inside After Effects, Premiere Pro or Resolve.
- [ ] **Resolve plugin:** `bun run build:resolve` has not been run with these changes.
- [ ] **Premiere, undo after reopening:** depends on clip `nodeId` staying the same. If it changes, undo finds nothing to remove.
- [ ] **Resolve, undo:** depends on `Timeline.DeleteClips` and on timeline item IDs staying the same.
- [ ] **Premiere, clip level in other languages:** if "Volume" and "Level" are translated, the code falls back to their usual position.
- [ ] **Premiere, new tracks:** adding a track uses the unofficial QE interface. If it fails, the sound is skipped and reported.

## Finding moments

- [ ] **After Effects, pops:** an overshoot is found only when it has its own scale keyframes, not when it comes from easing curves or expressions.
- [ ] **After Effects, exits:** a parented layer that moves out of frame is not recognised as leaving.
- [ ] **Resolve:** the kind comes only from the clip or marker name, then the clip length. Transitions are not read, and disabled clips are still analysed.
- [ ] **Premiere:** motion keyframes inside a clip are not read; only cuts, graphics, transitions and sequence markers.
- [ ] **All hosts:** at most 60 moments per analysis. The strongest are kept, spread over the whole timeline; the panel says so. Analyze a smaller part to get more.
- [ ] **Library:** a file that was never opened has no known length, so it is guessed from its size until the sound is placed. A guess can be wrong for unusual formats.

## Plan markers

- [ ] Moving a marker does not move its sound; only deleting it has an effect.
- [ ] Changing a sound after "Mark plan" does not update the marker text until the plan is marked again.
- [ ] If the panel reloads while a plan is marked, the markers stay until the next "Mark plan" or are deleted by hand.

## Timing and level

- [ ] **Resolve:** a sound that should start before the timeline begins starts with it, so its hit is late (reported after placing). Fix: trim the prepared WAV.
- [ ] Peaks are measured at 12 kHz, so very bright sounds can land louder than their target.
- [ ] Gain stops at +12 dB, so very quiet files can stay below their target.
- [ ] A file that cannot be decoded is treated as full scale, so it may land too quiet. Without a stored waveform it is also lined up on its file start.
- [ ] **Resolve:** level is written into the audio file, so changing it means placing a new file.

## Undo

- [ ] **After Effects before version 22:** no layer IDs, so only the normal After Effects undo works.
- [ ] **Resolve:** the pass's timeline must be open. If that timeline was deleted, its pass blocks undo of older passes.
- [ ] **Unsaved Adobe projects:** passes are lost when the panel closes.
- [ ] **Moved or renamed Adobe projects:** stored passes are no longer found, because they are keyed by project path.
- [ ] Only the last 20 passes per project are kept.

## Differs from the plan

- [ ] Premiere imports go into the existing "SoundDesigner" bin, not a separate "SoundDesigner SFX" bin.

## AI planning (Phase 2)

Not yet confirmed:

- [ ] The AI settings and brief have run in a browser with a stand-in service, never inside After Effects, Premiere Pro or Resolve.
- [ ] **API keys:** the Anthropic, OpenAI and Google requests follow their current documentation but have not been sent with a real key.
- [ ] **macOS:** finding the apps, cancelling and saving keys in the Keychain are untested.
- [ ] **Before release:** check that each AI company's terms allow a third-party panel to use the customer's own subscription through its app.

Limits:

- [ ] **Antigravity** is not supported yet. The test account was not eligible, so its output could not be recorded.
- [ ] **Codex:** its settings file is ignored, so its default model is used unless a model is entered in Settings. It keeps a few harmless built-in tools; commands, file reading, web search and plugins are off.
- [ ] Tested with Claude Code 2.1.358, Codex 0.180.0 and Gemini CLI 0.74.1. Older versions may reject an option and show that error.
- [ ] The location of the AI app and of earshot is filled in by a scan of the usual folders and PATH. It can be edited by typing; there is no Browse button.
- [ ] The AI sees at most 8 candidates per moment, chosen by the rules, and only names and tags. It does not hear the sounds.
- [ ] The brief is not saved when the panel closes.
- [ ] The AI's level is a change of -12 to +6 dB from the level of that kind. The plan described an absolute level instead.

## Chat and changing placed sounds (Phase 3)

Not yet confirmed:

- [ ] The chat has run in a browser with stand-in services, and its prompt with Claude Code, Codex and Gemini CLI, never inside After Effects, Premiere Pro or Resolve.
- [ ] **Premiere, moving a clip:** Adobe's page for `TrackItem.move` is unclear about its argument. The result is checked and reported, but a wrong move is not put back.
- [ ] **Resolve:** a change removes the clip and places a new one, so it depends on `Timeline.DeleteClips`.

Limits:

- [ ] A change that needs a new clip (another sound, any change in Resolve, or a sound cut off at the start of the timeline) loses effects the editor added to that clip.
- [ ] If placing the new clip fails after the old one was removed, the sound is missing until "Add" or "Update" is clicked again.
- [ ] A clip moved by hand, or by ripple edits, is left alone until it is back at its old time or the timeline is analyzed again.
- [ ] Levels changed by hand are not noticed. A change from the plan is added on top. Animated levels are left alone.
- [ ] Using the host's own undo on a chat change looks like a move by hand. Use Undo in the chat instead.
- [ ] After one message, Adobe hosts can have more than one undo step.
- [ ] **After Effects before version 22:** placed sounds cannot be changed, because layers have no ID.
- [ ] A new sound must be before the end of the last analyzed moment.
- [ ] Undoing an added sound leaves its row in the list, switched off.
- [ ] Only the last 12 messages are sent. The last 40 messages are kept on this computer after closing, for all projects together; "New chat" deletes them. After a new analysis or a restart, older messages can no longer be undone.
- [ ] A sound that cannot be prepared is left out and reported; its row stays ready to be added again.
- [ ] Closing the panel also forgets the plan. Its sounds can then only be undone as a whole.
- [ ] One library search and one new scan per message.
- [ ] Answers appear when they are finished, not word by word. Text is shown without formatting, and there is one chat, not a list of chats.
- [ ] "Undo N SFX" also removes sounds of that pass that were moved by hand. Undo on a single message leaves those alone.
- [ ] A new plan leaves out moments that already have a sound of an earlier plan. This is known only until the panel closes.
- [ ] With "Let the AI add sounds" off, new sounds wait for the Add button, but changes to sounds already on the timeline still happen at once.
- [ ] The AI can scan, plan, create, add, change and take back sound effects. It cannot edit video, music or anything else, and it reads no files.
- [ ] A scan from the chat does not listen to new files, to stay quick; "Analyze" in the SFX Assistant does.
- [ ] A first message without a plan scans the timeline with the current settings. If the selection has nothing to use, the whole timeline is scanned instead.

## Listening add-on, earshot (Phase 4)

Not yet confirmed:

- [ ] Listening, finding the best part and creating sounds ran with the real earshot 1.0.0 on Windows, outside the panel. The panel itself was tested with a stand-in, never inside After Effects, Premiere Pro or Resolve.
- [ ] Placing only a part of a long file, and copying a created sound into the project, have not run in a real host.
- [ ] **macOS:** finding, starting and stopping earshot is untested.

Limits:

- [ ] Setup adds earshot 1.0.0 only when none is found, and never updates or repairs an installed one. An installed earshot without its listening models needs `earshot doctor --fetch` in a terminal.
- [ ] Setup cannot show how much of the download is done, only the step. Its helper packages (such as torch) are the newest that fit, not fixed versions.
- [ ] Removing SoundDesigner does not remove earshot. That needs `uv tool uninstall earshot` or deleting its folders.
- [ ] **macOS setup:** the background download of earshot has never run on a Mac, only its script syntax was checked. It is not offered on Intel Macs, because torch no longer supports them.
- [ ] At most 60 new files are heard per analysis: the shortlists first, then files whose names say nothing. A large unnamed library is learned over several analyses.
- [ ] Cloud sounds are not listened to, and long cloud sounds are placed whole.
- [ ] Scores were tuned on earshot's own sounds. Impacts are recognised less well than clicks, whooshes and risers.
- [ ] "Listened" says that a sound matches its kind. It does not say that it is beautiful or fits the scene.
- [ ] The part taken from a long file is chosen when the sound is added, so the preview still plays the whole file.
- [ ] The "Create a sound" button is shown only for moments without any sound. In other cases, ask for one in the chat, which needs an AI.
- [ ] **Creating sounds** needs earshot 1.0.0 and English words. Things earshot does not know get the nearest sound it has, with a notice; a request without any known word is refused.
- [ ] A created sound may not have the exact length that was asked for.
- [ ] Created sounds are kept in the system's temporary folder, leave the list when the panel closes, and are deleted after 3 days, when another sound is created.
- [ ] A chat search listens to at most 150 sounds: matching names, the current candidates and sounds heard before.
- [ ] earshot stays in memory (over 2 GB) until it has been unused for 10 minutes or the panel closes.
- [ ] "Skip listening" stops the waiting; earshot still finishes the question it is working on.
