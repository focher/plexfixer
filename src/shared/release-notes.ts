/**
 * What changed, told once — the first time a version runs.
 *
 * The notes on the releases page are written for someone deciding whether to
 * update. These are for someone who already has: shorter, and only the part
 * that changes what they see. Each release links out to its full notes.
 *
 * Kept here rather than fetched, so the app can say what it is without a
 * network call, and so the text ships with the build it describes — a copy
 * downloaded in a year still explains itself.
 *
 * Adding a release means adding an entry here, newest first, in the same
 * commit as the version bump. A test fails if the version in package.json has
 * no entry, which is the reminder.
 */

import { RELEASES_URL } from './about.js'

export interface ReleaseChange {
  /** A heading that says what changed, not what area it was in. */
  title: string
  /** One short paragraph. The rest is on the releases page. */
  body: string
}

export interface ReleaseNote {
  /** Plain `x.y.z`, matching the version the app reports. */
  version: string
  /** The line under the version: what this release is about. */
  headline: string
  changes: ReleaseChange[]
}

/** Newest first. */
export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '0.5.4',
    headline:
      'Episodes tagged by iTunes, Subler or MetaX are no longer renamed to the wrong number, and a repair that fails inside ffmpeg says which track it was.',
    changes: [
      {
        title: 'Episodes keep their own numbers',
        body:
          'An MP4 holds two different things about an episode: `tves`, the number, and `tven`, a free-form '
          + 'ID. This app read the number out of the second, which is right for a file it tagged itself and '
          + 'wrong for every file iTunes, Subler or MetaX tagged \u2014 those put a production code in '
          + '`tven`, and for television that code is usually the season and episode run together. So a '
          + 'correctly named S2E2 read back as episode 202, and a repair with a naming pattern set renamed '
          + 'the file to S2E202. The number now comes from the atom that holds numbers, and is written to '
          + 'both. If a repair has already renamed files this way, repairing them again puts the names back.'
      },
      {
        title: 'A failed repair says which track ffmpeg refused',
        body:
          'ffmpeg names the stream it would not write in its own numbering \u2014 \u201caost#0:2\u201d is '
          + 'the third audio stream it was asked to produce, which is not a number shown anywhere else in '
          + 'the app, and working out which track it meant took replaying the whole mapping by hand. A '
          + 'failure now names the track the way every other screen does, and where the muxer refused a '
          + 'packet it says what to do about it: that track\u2019s own data is the problem, so remove it on '
          + 'the metadata screen or re-encode the file.'
      },
      {
        title: 'A lookup no longer rewrites a file to set tags it already has',
        body:
          'Writing metadata folded into a whole repair wrote every tag it was given, whether or not the file '
          + 'already said it \u2014 so anything that re-read an already-tagged file copied the whole thing '
          + 'from end to end to change nothing. It compares first now, the way saving an edit on its own '
          + 'always has, and the two paths share the one comparison.'
      },
      {
        title: 'The retry after a bad write stops blaming your network',
        body:
          'When a repair written to the temp folder could not be read back, the app suggested a network '
          + 'share might still be catching up \u2014 about a file that never went near the library. It now '
          + 'says that only when the file was written to the destination.'
      }
    ]
  },
  {
    version: '0.5.3',
    headline:
      'A watch folder takes what your download client finishes, converts it, names it and files it away \u2014 and holds anything that does not pass. One thing can be changed across a whole selection at once.',
    changes: [
      {
        title: 'Watch folders',
        body:
          'Name a folder your download client writes into, and what lands there is carried all the way into '
          + 'your library: converted to an m4v, tagged from what Radarr or Sonarr says it is, named by a '
          + 'pattern and filed where Plex expects it \u2014 a folder per film, a season folder per episode. '
          + 'Radarr and Sonarr are asked whether a download has actually finished rather than it being '
          + 'guessed at from the file; anything they have not heard of waits until it stops changing. '
          + 'Nothing in a watched folder is moved, renamed or deleted \u2014 it is only read, so a torrent '
          + 'goes on seeding. It runs while the app is open, and there is a new Arrivals tab showing what '
          + 'each file is doing and what was decided about it.'
      },
      {
        title: 'Anything that does not pass is held, not filed',
        body:
          'A converted file is read back and the same rules the library uses are asked about it. One that '
          + 'still has something wrong goes to a hold folder instead of your library, with the findings '
          + 'attached and a button to place it anyway. A file nothing could identify, or whose name could '
          + 'not be worked out, is held too \u2014 a film filed as '
          + '\u201cthe.movie.2019.1080p.x264-GROUP\u201d costs more to find later than one sitting in hold.'
      },
      {
        title: 'One change, across a whole selection',
        body:
          'Bulk \u2192 Edit tracks sets the video track\u2019s language on every file you have ticked. It '
          + 'shows which of them disagree before anything is written \u2014 \u201c312 will change, 88 '
          + 'already say English\u201d \u2014 and the ones that already say it are left out of the run '
          + 'rather than queued and skipped. Written into each file where it lies, so a library is a '
          + 'minute rather than a week.'
      },
      {
        title: 'Saving one change keeps you where you were',
        body:
          'Saving an edit on its own no longer throws you to the queue. It is a few bytes written into the '
          + 'file, usually finished before the queue has finished drawing, and the row you were looking at '
          + 'now re-reads itself when it is done. The metadata screen also reads the file before it opens, '
          + 'so what you are editing is what is on disk rather than what the last scan found.'
      },
      {
        title: 'A saved edit that changes nothing says so',
        body:
          'An edit whose values the file already holds used to be answered with \u201cAlready Plex-ready '
          + '\u2014 nothing to change\u201d, which reads as the app having lost it. The queue now says the '
          + 'file already says what you asked for, and lists what that was. Writing a tag a file already '
          + 'carries no longer rewrites the file either, which it had been doing on every lookup.'
      }
    ]
  },
  {
    version: '0.5.2',
    headline: 'A file repaired in an earlier run stops being offered for the repair it has already had, tracks can be removed by hand, and the lists\u2019 columns can be dragged.',
    changes: [
      {
        title: 'The list learns what the queue just read',
        body:
          'Every file is probed again on its way into the queue, and that reading \u2014 not the one the row was '
          + 'built from \u2014 is what the repair is decided by. It used to be thrown away, so a file already put '
          + 'right went on being listed as needing the same repair: queued again, skipped again, for ever. The '
          + 'row is now corrected from what the queue read.'
      },
      {
        title: 'A skipped repair explains itself with the file it actually read',
        body:
          'The report for a job was written from the library row, which is as old as the last scan. A skipped '
          + 'file could print \u201cnothing to change\u201d directly underneath a blocker and a two-step plan that no '
          + 'longer applied to it. A job now carries the analysis it was decided from, and that is what its '
          + 'report describes.'
      },
      {
        title: 'Tracks can be removed by hand',
        body:
          'Each track on a file\u2019s metadata screen has a delete button. A removed track is struck out until '
          + 'the file is written, and one click puts it back. The last video track and the last audio track '
          + 'stay, and the screen says why. Taking a track out means writing the file again without it, so the '
          + 'cost shown is the copy it really is, not a header edit.'
      },
      {
        title: 'The columns can be dragged',
        body:
          'Drag the edge of any heading in the library or the queue to resize that column; double-click it to '
          + 'put it back, or press Escape part-way through a drag. Columns you have not touched keep the width '
          + 'they had, including the narrower one a small window uses. The queue, which had no headings at all, '
          + 'now has them.'
      }
    ]
  },
  {
    version: '0.5.1',
    headline: 'A repair copied back onto a network share is no longer thrown away at the last step.',
    changes: [
      {
        title: 'A finished copy onto a share is kept',
        body:
          'After copying a repair back out of the temp folder, the file was flushed to disk in the one way '
          + 'macOS offers for a local drive \u2014 asking the drive itself to commit. A network share has no '
          + 'drive to ask and answers that it cannot, which was read as a failed copy, so a repair that had '
          + 'already arrived in full was discarded and the original put back. The flush now settles for what '
          + 'the share can do.'
      },
      {
        title: 'A flush that genuinely fails still stops the repair',
        body:
          'Only \u201cthis filesystem has no such thing\u201d is accepted. A share that is full, disconnected or '
          + 'refusing still fails the repair and leaves the original where it was, which is the whole point '
          + 'of checking.'
      }
    ]
  },
  {
    version: '0.5.0',
    headline: 'Repairs can be copied back from the temp folder several at a time, and the queue measures whether that is actually faster.',
    changes: [
      {
        title: 'Several files can be copied back at once',
        body:
          'A repair written to a temp folder is copied back to the library when it finishes, and until now '
          + 'those copies waited for each other, one file at a time. Output now has a checkbox for copying '
          + 'several back at once and a number for how many \u2014 at most the number of files being worked on, '
          + 'since a copy belongs to a repair. It is off to begin with, because more streams is not always '
          + 'faster.'
      },
      {
        title: 'The queue measures the link and says what to set',
        body:
          'Whether a second copy adds speed or merely halves the first one depends on the share, the disk '
          + 'and the network, and the only way to know is to measure. While copies are running the queue '
          + 'credits every byte to the number of copies in flight at the time, so it can compare one stream '
          + 'against two on the link itself. When one is clearly faster it offers the better setting above '
          + 'the job list, with both rates, and applies it to the running queue when you accept.'
      },
      {
        title: 'It stays quiet unless it is sure',
        body:
          'No suggestion appears until a setting has had twelve seconds and 192 MB to prove itself, and none '
          + 'appears for a difference under twelve per cent. If copies are queueing and only one setting has '
          + 'ever run, the queue offers to try one more and says plainly that it is an experiment it will '
          + 'then measure.'
      }
    ]
  },
  {
    version: '0.4.1',
    headline: 'Typing into a Settings field no longer sends the cursor to the end of it.',
    changes: [
      {
        title: 'The cursor stays where you put it',
        body:
          'Every field in Settings saves as you type, and the text on screen was only replaced once the save '
          + 'came back. That put the cursor at the end of the field on every character, so correcting the '
          + 'middle of a translation endpoint, a binary path or a remote host meant retyping the rest of it. '
          + 'What you type now appears at once and is saved behind it.'
      },
      {
        title: 'Fast typing cannot be undone by a slow save',
        body:
          'Each character was its own save, each save answered with a whole copy of the settings, and those '
          + 'answers need not come back in the order they were sent. A slow one could put a field back as it '
          + 'was several characters ago. A save may now only set a field that nothing newer has changed.'
      }
    ]
  },
  {
    version: '0.4.0',
    headline: 'The app is now called Video File Fixer, and a repair written to a temp folder lands under the film\u2019s own name.',
    changes: [
      {
        title: 'A new name, and a fresh start for settings',
        body:
          'Everything it keeps \u2014 your scan folders, the rest of Settings, any Whisper model you downloaded '
          + 'and every saved SSH host key \u2014 lives in a folder named after the app. Renaming the app means a '
          + 'new folder, so this version opens as a new install would. Point it at your library again and '
          + 'download any model you use. The old folder is left alone, and the previous version still starts '
          + 'with everything in it.'
      },
      {
        title: 'Older backup folders are no longer skipped',
        body:
          'Backups used to go into a hidden folder named after the old app, and a scan stepped over it. This '
          + 'version only knows the new name, so a library repaired before today will have those old folders '
          + 'walked and every original inside one listed as a film to repair. Rename each one to '
          + '.videofilefixer-backups, or delete the ones you no longer want, and they go back to being skipped.'
      },
      {
        title: 'The repair is copied straight onto the film\u2019s own name',
        body:
          'With a temp folder set, the finished file used to be copied next to the film under a temporary name '
          + 'and then renamed. Now the original is moved into the backup folder first and the repair is copied '
          + 'directly to where it was, under its own name \u2014 one pass over the link instead of two. If the '
          + 'copy does not finish, the half-written file is removed and the original goes straight back.'
      },
      {
        title: 'A copy back no longer fails on permissions',
        body:
          'Copying out of the temp folder also tried to carry the file\u2019s permissions, access lists and '
          + 'extended attributes across. A share, or any disk that is not APFS, refuses those \u2014 and the copy '
          + 'then failed with \u201cOperation not permitted\u201d after writing every byte. Only the bytes are '
          + 'copied now, and the new file takes the permissions its folder gives anything else.'
      }
    ]
  },
  {
    version: '0.3.13',
    headline: 'With a temp folder set, files are read several at a time and written back one at a time.',
    changes: [
      {
        title: 'One copy reaches the library at a time',
        body:
          'Several repairs at once suit a share well while they are reading \u2014 that is what Files at once is '
          + 'for. The copy at the end is the opposite: all write, all to the same place. Two of those at once '
          + 'make a disk seek between two streams and a share split its upstream in half, and both land later '
          + 'than they would have done in turn. So the copies now go one at a time.'
      },
      {
        title: 'Waiting to write does not cost a reading slot',
        body:
          'A repair that is copying has nothing left to read, so it gives its place in the queue up for the '
          + 'duration and another file starts being read behind it. Files at once now means what it says even '
          + 'while a copy is running: set it to two and two files are read while a third is written. The queue '
          + 'never runs more than one file ahead of the copies, so the temp folder holds at most one more film '
          + 'than Files at once, however long the queue is.'
      },
      {
        title: 'The wait is shown and measured',
        body:
          'A file waiting its turn says so in the queue, and the time it waited is recorded apart from the time '
          + 'it spent copying \u2014 so a repair that waited twenty minutes is not read as a copy that took '
          + 'twenty minutes. If the waits are adding up, the timing report says so and names the setting to '
          + 'change.'
      }
    ]
  },
  {
    version: '0.3.12',
    headline: 'Repairs can be written to a fast local disk first, and copied to the library once.',
    changes: [
      {
        title: 'Write through a temp folder',
        body:
          'Output now has a temp folder setting. Point it at a fast local disk and a repair is written there '
          + 'rather than across the network: ffmpeg writes a mux as thousands of small blocks, which is the '
          + 'slowest way to use a share, and the share then takes one sequential copy of a file that is '
          + 'already whole. Nothing happens to the original until that copy is back beside it and checked '
          + 'byte for byte \u2014 only then is the original moved aside and the repair renamed into its place, '
          + 'so a copy that fails costs the copy and nothing else. Backups are kept or removed exactly as '
          + 'before. The folder is ignored where it would not help: in remote mode, and for any repair whose '
          + 'destination turns out to be on the same disk.'
      },
      {
        title: 'Dolby Vision and subtitle muxes use it too',
        body:
          'Converting a Dolby Vision profile 7 stream writes a working file the size of the film\u2019s video '
          + 'track, and putting subtitles into a film rewrites the whole film. Both went to the share; both '
          + 'now go to the temp folder when one is set.'
      },
      {
        title: 'Leftovers from a repair that crashed are recognised again',
        body:
          'A repair writes to a hidden working file and deletes it however it ends, so only a crash leaves one '
          + 'behind. The pattern that recognises those names still expected a process id, which a webview does '
          + 'not have \u2014 so for several releases the app did not know its own leftovers: a full-size copy of '
          + 'a film was never swept, and the next scan read it as a film in the library. Fixed, and the temp '
          + 'folder is swept before each repair that uses it.'
      }
    ]
  },
  {
    version: '0.3.11',
    headline:
      'The track that should play is written first, and one change to a file can be saved without rewriting it.',
    changes: [
      {
        title: 'The right track is written first, not just flagged',
        body:
          'Many Plex clients never read the default flag \u2014 they play whichever audio track comes first and ' +
          'nothing else. So a file with every flag set correctly still opens on the commentary, or in the ' +
          'wrong language, on half the devices in a house. The track that should play is now moved to the ' +
          'front of the file as well as flagged, and the same for the subtitle that should come up. It only ' +
          'asks for a move where the first track would really play as the wrong thing \u2014 another language, ' +
          'a commentary, or image subtitles that a client would burn into the picture \u2014 because moving a ' +
          'track means rewriting the file, and two English tracks play the same either way.'
      },
      {
        title: 'Save one change without rewriting the film',
        body:
          'The metadata screen now offers Save this alone beside Save and repair, and costs both before you ' +
          'choose. A language tag or a default flag is a fixed-width field, so saving it on its own writes a ' +
          'few bytes where the file lies \u2014 no copy, however large the film \u2014 and the file is then read ' +
          'again on its own. That order matters: a video track that says it is Japanese changes which audio ' +
          'track should play, and therefore which should come first, so the scan after the edit is the one ' +
          'that knows what it is looking at.'
      },
      {
        title: 'Matroska headers can be edited in place too',
        body:
          'Writing a language tag or a default flag straight into the header used to be an MP4 privilege, ' +
          'which left most of a disc-ripped library copying 60 GB to change three letters. MKV does it now ' +
          'as well. Matroska leaves out a field that holds its default value, though, so a track that does ' +
          'not say what language it is has nowhere to write one \u2014 that file is still copied, and the job ' +
          'log says exactly why.'
      }
    ]
  },
  {
    version: '0.3.10',
    headline:
      'A repair says it is running while it is running, and a Dolby Vision conversion says how far it has got.',
    changes: [
      {
        title: 'A repair no longer says \u201cQueued\u201d for an hour while it works',
        body:
          'A repair was not marked as running until ffmpeg was about to be handed a command \u2014 and everything ' +
          'before that point reaches the disk: the checks for an in-place edit, a subtitle pass, and a Dolby ' +
          'Vision conversion that reads the whole film. Converting a 60 GB profile 7 film is an hour of work ' +
          'that was spent under a word meaning it had not begun, which is most of why a queue doing exactly ' +
          'what it should looked like one that had died. The time a repair took is measured from the same ' +
          'moment now, so a conversion that ran first counts as part of what it cost.'
      },
      {
        title: 'A Dolby Vision conversion reports what it has written',
        body:
          'Neither program in it will say: ffmpeg\u2019s progress goes down the pipe into dovi_tool, and dovi_tool ' +
          'draws a progress bar for a terminal rather than reporting to whatever started it. So the file ' +
          'being written is asked its size every few seconds, and the row says how much is there. No ' +
          'percentage \u2014 how much smaller the result is than the film is exactly what the conversion is ' +
          'deciding, and a percentage would be a guess that stops at seventy.'
      }
    ]
  },
  {
    version: '0.3.9',
    headline:
      'A repair can no longer die without telling you \u2014 and on Windows, Dolby Vision profile 7 films were all dying of a program that never made it into the installer.',
    changes: [
      {
        title: 'A queue that looked stuck was full of repairs that had already failed',
        body:
          'A repair that went wrong in a place nothing was expecting reported nothing at all. The queue did ' +
          'everything right \u2014 it freed the slot and started the next one \u2014 but the row went on saying ' +
          '\u201cQueued\u201d for good. Pick eight files, have seven of them fail instantly, and what is left looks ' +
          'exactly like a broken queue: one repair running and seven rows apparently waiting their turn ' +
          'behind it. A repair now either says what became of it or the queue says it for them.'
      },
      {
        title: 'Windows never had dovi_tool, so every profile 7 film failed',
        body:
          'Converting Dolby Vision profile 7 needs dovi_tool, and the Windows installer has never contained ' +
          'it. The build fetched it correctly and then failed to put it in place \u2014 the runner unpacks on one ' +
          'drive and builds on another, and moving between them needs a copy rather than a rename. Fetching ' +
          'it is allowed to fail without failing the release, so the build went green and said nothing. ' +
          'Windows builds now ship it, and profile 7 films convert as they always should have.'
      },
      {
        title: 'Save diagnostics… now saves',
        body:
          'It did nothing at all \u2014 no file, no dialog, no error. The window had never been given permission ' +
          'to open a save dialog, so asking for one failed silently. It works, and if it ever fails again it ' +
          'says so and points at Copy instead.'
      }
    ]
  },
  {
    version: '0.3.8',
    headline:
      'When something stalls, the app can now say what it is waiting on \u2014 and one unreadable file no longer takes the rest of a batch down with it.',
    changes: [
      {
        title: 'Diagnostics says what the app is waiting on',
        body:
          'A queue that appears stuck looks the same whether it is holding while a batch arrives, out of slots, ' +
          'or sitting on one call to a file server that has not come back \u2014 and the log could not tell them ' +
          'apart, because a call that hangs never gets as far as logging anything. Queue \u2192 Diagnostics now ' +
          'opens with every call that started and never finished, and how long ago. Underneath it: where the ' +
          'queue stands, what every kind of call cost, and a timestamped account of what the app did. Copy it ' +
          'or save it to a file. Nothing that could be a password or an API key is written into it.'
      },
      {
        title: 'A repair reports itself during the checks that come before it',
        body:
          'Two checks run before a repair commits to anything \u2014 whether the tags alone would do, and whether ' +
          'the header can be edited where it lies rather than the file being rewritten. Both reach the disk, ' +
          'and on a network share either can take a long time. The row reads \u201cConnecting\u201d throughout, which ' +
          'on a slow share is indistinguishable from a repair that has not started. They are now timed and ' +
          'named in the report.'
      },
      {
        title: 'One unreadable file no longer silently cancels the rest of the batch',
        body:
          'Every file is re-probed on its way into the queue, which reaches the disk \u2014 so a file moved, ' +
          'renamed or unmounted since the scan threw, and the throw took the whole batch with it. Every file ' +
          'after it was never queued and nothing said so. It is now one file\u2019s failure, written into the ' +
          'report, and the rest of the selection is queued as asked.'
      }
    ]
  },
  {
    version: '0.3.7',
    headline:
      'The services you already run \u2014 Radarr, Sonarr and Bazarr \u2014 are asked about your files instead of a database being asked to guess at their names.',
    changes: [
      {
        title: 'Radarr and Sonarr are asked first, and they are not guessing',
        body:
          'Looking a film up used to mean reading a title out of \u201cthe.movie.2019.1080p.x264.mkv\u201d and asking ' +
          'themoviedb.org what that might be \u2014 which is the step that gets a film wrong. If you run Radarr or ' +
          'Sonarr, they already know: they put the file where it is. Switch them on under Settings \u2192 Services ' +
          'and they are asked first, with the file\u2019s path, and themoviedb.org is asked only about files they ' +
          'have never heard of. An episode comes from the file Sonarr imported rather than from the numbers in ' +
          'its name, which is the case nothing else gets right when a release is numbered differently from the ' +
          'series. In a bulk lookup, a row matched this way arrives ticked: it is not a better guess, it is not ' +
          'a guess.'
      },
      {
        title: 'Your library manager is told when a file has been replaced',
        body:
          'Video File Fixer repairs \u201cDune (2021).mkv\u201d into \u201cDune (2021).mp4\u201d and moves the original into the backup ' +
          'folder. Radarr\u2019s record still points at the .mkv: the film reads as missing, and on its next ' +
          'search Radarr downloads a replacement for a film sitting exactly where it left it. A finished repair ' +
          'now asks Radarr or Sonarr to look at the folder again \u2014 the same thing their own \u201cManual Import\u201d ' +
          'button does. Nothing happens if you do not run them.'
      },
      {
        title: 'Subtitles can come from Bazarr instead of OpenSubtitles',
        body:
          'Bazarr already has your accounts at every subtitle provider, your languages and your scoring rules. ' +
          'Asking it is asking all of them at once, under settings you decided on once. It does not hand a ' +
          'subtitle back the way a subtitle service does \u2014 it fetches the file into the film\u2019s own folder and ' +
          'answers with nothing \u2014 so Video File Fixer waits for the file to appear and reads what actually arrived, ' +
          'and says so plainly if nothing does. A subtitle that was already there is never mistaken for the one ' +
          'just fetched.'
      },
      {
        title: 'A bulk lookup no longer stops halfway and sits there',
        body:
          'Looking up a selection could stall on \u201cSearching\u2026 4 of 6\u201d for good, with no error and nothing to do ' +
          'but cancel. The flag that stops the searches was being set by a cleanup that ran whenever the window ' +
          'behind the dialog redrew, and nothing ever set it back.'
      }
    ]
  },
  {
    version: '0.3.6',
    headline: 'Drag the queue into the order you want, and a finished repair is no longer thrown away over a question asked too early.',
    changes: [
      {
        title: 'Drag a waiting repair anywhere in the queue',
        body:
          'A scan queues repairs in the order it walked the library, which is nobody\u2019s order of preference \u2014 and ' +
          'the one film you want tonight ends up behind forty others. Every waiting repair now has a grip ' +
          'handle: take hold of it and drop the row wherever you want it, in one gesture. The one at the ' +
          'front of the queue says \u201cnext\u201d rather than \u201cqueued\u201d. The handle takes focus, so the arrow keys move ' +
          'a repair a place at a time without a mouse. What is already running stays where it is: it has a ' +
          'file open and a temporary half written.'
      },
      {
        title: 'A repair is asked twice before it is given up on',
        body:
          'A 13 GB remux across a network share ran for thirteen minutes, ffmpeg finished cleanly, and the ' +
          'result was discarded \u2014 because the share had not caught up with its own write. The index was ' +
          'visible, the data behind it was not, and the check that followed a fraction of a second later read ' +
          'a file that did not add up. The output is now measured against what ffmpeg says it wrote, and the ' +
          'check is tried again a few seconds later. Something genuinely broken still fails every attempt.'
      },
      {
        title: 'Failures say what actually went wrong',
        body:
          'ffmpeg and ffprobe narrate as they work: every decoder complains on the way past, and the sentence ' +
          'naming the real fault is printed last, after all of it. Video File Fixer kept the first line and dropped ' +
          'the rest, so the repair above was reported as an AAC decoder warning while \u201cInvalid data found ' +
          'when processing input\u201d sat on the line below it, discarded. A failed check now quotes the verdict ' +
          'and keeps everything printed underneath it.'
      }
    ]
  }
]

/**
 * `-1`, `0` or `1`, comparing `0.2.10` above `0.2.9` rather than below it.
 *
 * Anything after a `-` or `+` is ignored, and a part that is not a number
 * counts as zero: a version this cannot read sorts low rather than throwing,
 * which at worst shows notes that have been seen before.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] =>
    version
      .trim()
      .split(/[-+]/)[0]
      .split('.')
      .map((part) => {
        const value = Number.parseInt(part, 10)
        return Number.isFinite(value) ? value : 0
      })

  const left = parts(a)
  const right = parts(b)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  return 0
}

/** Newest first, whatever order the table was written in. */
function newestFirst(notes: readonly ReleaseNote[]): ReleaseNote[] {
  return [...notes].sort((a, b) => compareVersions(b.version, a.version))
}

/** The notes for `version` and everything older, newest first. */
function upTo(version: string, notes: readonly ReleaseNote[]): ReleaseNote[] {
  return newestFirst(notes).filter((note) => compareVersions(note.version, version) <= 0)
}

/**
 * What this run should show, newest first — empty when there is nothing to say.
 *
 * `lastSeen` is the version that last showed its notes, or `undefined` on a
 * machine that has never recorded one. That covers two different people: a
 * fresh install, and someone who updated from a version released before this
 * screen existed. They are told apart by nothing available here, so both are
 * shown the current release and no further back. A new user gets one screen
 * saying what the thing they just installed recently gained, rather than a
 * history of releases they never ran.
 *
 * Skipping versions is not skipping notes: updating from 0.2.4 straight to
 * 0.2.6 shows both. Notes newer than what is running are never shown — a
 * downgraded install is not told about a version it does not have.
 */
export function notesSince(
  lastSeen: string | undefined,
  current: string,
  notes: readonly ReleaseNote[] = RELEASE_NOTES
): ReleaseNote[] {
  const available = upTo(current, notes)
  if (lastSeen === undefined) {
    // Only the current release, and only if it has an entry at all.
    return available[0]?.version === current ? [available[0]] : []
  }
  return available.filter((note) => compareVersions(note.version, lastSeen) > 0)
}

/**
 * What "What's new" shows when it is asked for rather than shown.
 *
 * The newest notes this build has, which is normally its own version — and on
 * a build whose notes were never written, the release before it rather than
 * nothing.
 */
export function latestNotes(current: string, notes: readonly ReleaseNote[] = RELEASE_NOTES): ReleaseNote[] {
  const available = upTo(current, notes)
  return available.length > 0 ? [available[0]] : []
}

/** The releases page, at this version's entry. */
export function releaseUrl(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`
}
