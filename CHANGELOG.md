# Change Log

All notable changes to the "LLM Tokenizer" extension will be documented in this file.

Check [Keep a Changelog](https://keepachangelog.com/) for recommendations on how to structure this file.

## [2.6.1] - 2026-12-13

### Changed
- **The model registry, checked again against each provider's
  documentation on 2026-12-12.**
  - Added: GPT-6.3 Astra, GPT-6.2 Sol and Astra, Gemini 4 Neon and
    Hydrogen, and MiniMax M4, which are estimated: OpenAI has not said which encoding GPT-6 uses,
    Google's SDK maps no Gemini 4 to a vocabulary, and M4's weights are not
    out yet. GLM-5.4 counts exactly, with the tokenizer of GLM-5, whose base
    model Zhipu says it is built from, and so does Hy4 flash, with Hy4's.
    Qwen4 35B-A3B counts exactly, with the tokenizer.json Qwen publishes
    beside its own, and Qwen4-Max is estimated: Qwen names no open model it
    is based on.
  - Counted exactly now: Hy4, whose weights Tencent has published, with
    the tokenizer that came with them.
  - Shut down, and so gone, a saved choice moving to the replacement its
    provider names: GPT-5 and o3 (11 December, to GPT-6.2 Sol), Claude
    Sonnet 4.5 (30 November, to Sonnet 5.5), Gemini 2.5 Pro and 2.5 Flash
    (routed since 1 December to 3.8 Flash and 3.5 Flash-Lite), Hy4 preview
    (7 December, to Hy4) and Grok Build 0.1 (19 November). xAI names no
    replacement for Grok Build, so it moves to Grok 4.7, the model xAI gives
    for code, as does Grok Code Fast, which Grok Build served.
  - Gone too, as their providers retire them later this month: Gemini 4
    Argon (routed to 4 Carbon from 15 December), Kimi K2.7 Code and K2.6 (by
    the end of December, to K3.1 Pro) and Hy3 (30 December, to Hy4 flash).
  - Deprecated, and kept for now: Claude Opus 4.5 (shut down on 22 January)
    and Gemini 3.1 Flash-Lite (7 May).
  - `mistral-large-latest` and `mistral-large` mean Mistral Large 4 now, as
    Mistral's documentation gives them, where they meant Large 3.

  That makes 94 models across 13 providers, 54 of them counted with the
  model's own tokenizer.
- **OpenAI's models count faster**: file by file, 13% faster in VS Code
  1.105 and 39% in 1.149 over this repository's files, and twice as fast
  over plain English; and the scan of a large workspace no longer slows
  down as it goes on. A single file of more than a million characters can
  count up to a third slower (`gpt-tokenizer` 4.1.2).

### Fixed
- **A byte-order mark inside a .gitignore no longer leaves the whole folder
  uncounted.** A line holding only one, anywhere but the first line, made
  every file in the folder ignored, so the project total and Count Tokens
  left all of it out. A .gitignore is now matched as git matches it in
  this and four more cases: a mark before a name is part of the name, a
  line holding only `!` no longer brings back what the lines before it
  ignore, `***/` works like `**/`, and a line ending CR CR LF keeps one CR
  in its pattern, as in git, so a .gitignore saved that way no longer
  leaves out what git does not.
- **A folder's .gitignore takes precedence over its .git/info/exclude, as
  in git.** Where both had a rule for a path, the exclude file's won, so
  `!keep.log` in the .gitignore did not bring back a file that `*.log` in
  the exclude file ignored. And a file or folder at the top of the
  workspace folder whose name starts with two dots, such as `..bak`, was
  taken for one outside it, so no rule matched it or anything in it.
- **Text holding U+0085 or a byte-order mark (U+FEFF) counts as the
  model's own tokenizer counts it**, for every model counted exactly. The
  tokenizers read U+0085 as whitespace and U+FEFF as not, the reverse of
  JavaScript, and the libraries that run them here followed JavaScript or,
  for OpenAI's models and Kimi, dropped the mark from the start of a token
  they looked up: such text could count a token or more off, either way.
  They now read them as the model does (`@huggingface/tokenizers` 0.2.0,
  `gpt-tokenizer` 4.1.2).
- **Every model counted exactly counts characters new in Unicode 16.0 and
  17.0 as its own tokenizer does**, and `'ſ` after a word, which those that
  fold case take for `'s`. VS Code reads character classes from its own
  Unicode tables, 15.1 in VS Code 1.105 and 17.0 in 1.149, where these
  tokenizers read 16.0's, so a character new in either, such as an
  Egyptian hieroglyph or a CJK Extension J character, beside an
  apostrophe, a digit, a punctuation mark or a space, could count a token
  or two off. All of them now read 16.0's tables on every VS Code:
  OpenAI's models and Kimi with those of `gpt-tokenizer` 4.1.2, the models
  whose tokenizer is downloaded with tables of the extension's own, which
  leave text holding no such character to VS Code's, as it was.
- **Qwen3.6 27B and 35B-A3B, Qwen3.8, MiniMax M3 and M3.1 Flash, and MiMo
  V2.6 normalize text as their tokenizers do**, with Unicode 9.0's tables.
  VS Code's composed and reordered the marks added to Unicode since, such as
  Dives Akuru's two-part vowels, which these tokenizers leave as they are,
  so text holding one could count up to 8 tokens off.

## [2.6.0] - 2026-12-06

### Added
- **Codex's accounts.** Codex writes, from version 0.157, the ChatGPT user
  and workspace each thread was created with, by id, in the first line of
  its record. Each of Codex's responses and usage limits now counts under
  its own thread's account: a subagent's or a fork's started under another
  login under that one, and a thread resumed under another account under
  the one that created it, as Codex records no other. Codex records no
  name, which only its credentials hold, and those are never opened: an
  account is *Account 1*, *2*… by first use, with the plan Codex reported
  as its newest thread began, in Codex's own words, as *Account 2 (Pro
  200)*, until **Name…** gives it a name of your own, kept by its user's id
  in a new setting, **Codex Account Names**, which Settings Sync leaves out
  as it does Claude Code's. Threads created before 0.157, signed in with an
  API key or to another model provider, or imported from another agent,
  are Codex's *Not recorded*. Each of Codex's records still there is read
  again once, whole, to give its rows their account; one deleted since keeps
  its tokens, as *Not recorded*, and Claude Code's are left as they are.
- **A row opens to its details.** A row of Sessions, Projects or Accounts
  opens, at a click anywhere on it or Enter on its first cell, to a band
  beneath it, as the editor shows a thing's detail in place: a session's
  agent, whole id and folder, each with a Copy, its requests and active time
  in the range with when they began and ended, its accounts and when each
  began, what it processed, every model it went through and its compactions;
  a project's folder, its sessions, what it processed and its share, its
  agents' shares, its accounts and its largest sessions; an account's agent,
  where two agents' are listed, its ids, numbers and names, when it was
  used, its other organizations or workspaces, its requests, sessions, what
  it processed and its share, its projects and the usage limits it reached,
  with **Show Only This Account**.
  Several stay open, through updates, sorts, page turns, filters and the
  panel hidden, until closed, **Collapse All**, or Escape in one. What a
  row's hover said before, an id, an account, a span, models and compaction
  sizes, is in its details, where a keyboard, a touch and a screen reader
  reach it.
- **Notes behind an (i).** What a term means is no longer a paragraph under
  its section: an (i) beside the total's line, the **Usage limits reached**
  and **Accounts** headings and the **Active** column, and beside the
  account filter while sessions that record no account are chosen, opens a
  tip with what that paragraph said, as the editor draws its own hovers: on
  hover, on keyboard focus, or kept open by a click until Escape, a click
  elsewhere or the (i) again. A screen reader reads it as the (i)'s
  description.

### Changed
- **Export CSV… saves a file.** Both pages' **Export CSV** copied the CSV
  to the clipboard. It now asks where to save it, with a name for what it
  holds, as `agent-usage-codex-30d-2026-11-30.csv` or
  `token-summary-<workspace>-<day>.csv`, in the folder of the last export,
  else the workspace's first, else the home folder, and offers to open the
  file or to show it in the system's file manager; one that cannot be
  written says why. Agent Usage's is beside **Refresh**, out of
  Diagnostics. **Copy** and **Copy Sessions** still copy to the clipboard.
- **Accounts are every agent's.** With every agent's sessions, the account
  filter lists each agent's accounts under its name, the Accounts table
  says whose each is, and its shares are of every agent's tokens.
- **Claude Code run from the Claude app records no account** (2.1.330 and
  2.1.331, measured): its sessions stay *Not recorded*, and the page and
  the README now say so among the reasons.
- **Lists in a narrow panel.** A list too wide for its panel broke its words
  and figures wherever they met its edge. Each now gives up, as the panel
  narrows, the columns it needs least, which its rows' details show, and
  keeps the rest whole: Sessions gives up Compactions, then Requests, Agent
  and Active, writes when a session started on two lines, then gives up
  Project; Projects gives up Share, then Sessions; Accounts, Share,
  Sessions, then Agent; and in the narrowest panel each keeps what opens its
  rows alone. A date no longer breaks at its hyphens, in a list, a row's
  details or the line beside **Refresh**, and the range, agent and scope
  buttons wrap whole. Nothing else runs past the panel's edge: a list's
  pager and **Collapse All** go beneath its heading; an address, a file's
  or a host's name breaks where it must, a time zone after its slashes;
  Diagnostics' facts each go beneath its name, as a row's details' do; and
  a long account name in the account filter ends in an ellipsis.
- The off page says, for each agent, what its reading reads and shows,
  that it keeps nothing of what was said and sends nothing anywhere, and
  its **Turn On**; all of what it reads and keeps, as before, is under
  **Everything it reads and keeps**.

### Fixed
- **Agent Usage comes back where it was.** Hidden and shown again, the page
  came back at its top, every list on its first page and in its own order.
  It now goes back to its scroll, each list's sort and page, its open
  details and an open Diagnostics, and keeps the reader's place by the
  heading or row nearest the window's top, which a banner coming in above
  no longer moves, unless the page is at its very top.
- Pressed buttons, as the range, the scope and the agent chosen, show in
  High Contrast themes too.
- A focused range, agent or scope button is ringed whole: the button after
  it covered the ring's side, and a pressed one beside it, filled with the
  ring's colour, hid it. A control Tab reaches at the window's edge comes
  into view with its ring.
- In a Windows contrast theme, the range, agent and scope chosen are
  underlined: they looked like the others.
- A usage limit counted where a read of a record of Codex before 0.145
  ended, on a full window, is withdrawn once the response it was the
  headers of follows, though Codex archived or compressed the record
  before the next read.

## [2.5.0] - 2026-11-27

### Added
- **Codex.** The usage panel reads OpenAI Codex's session records too, which
  its command line, its editor extension and its desktop app all write under
  Codex's home (`~/.codex`, or `CODEX_HOME`): its `sessions` and
  `archived_sessions` folders, plain or compressed. Turned on apart, with a
  setting of its own, **Enable Codex Usage**, off by default, and **Codex
  Data Directory** for a home the editor cannot see; nothing is read until
  it is. Each model response counts once, by its response id from Codex
  0.153 and by the running total it moved before, on its model and effort,
  in its session: a subagent's in the session of the thread that began it,
  and a fork's copy of its parent's history in its parent's alone. A usage
  limit reached is listed with the window that was full, or the meter Codex
  names it by, as is the spend limit of an API key, a project or an
  organization, and a compaction is counted in its session, with no size,
  which Codex does not record. Of Codex's records only the lines that count
  tokens, name a model, or say where a session, a turn or a review begins
  and ends, or where a history is compacted, are read, never a response's
  content or a tool's output; its credentials, configuration, prompt history
  and databases are never opened. A compressed record cut short or damaged
  is a file that could not be read, never one imported in part.
- **Every agent's, or one's.** Once the history holds two agents' sessions,
  a filter beside the range shows every agent's or one's: totals, days,
  models, projects, sessions, limits and the CSV's rows. With every agent's,
  a **By agent** section gives each one's share, the Sessions table says
  whose each is, and each usage limit names its agent. The CSV and **Copy
  Sessions** open with an `agent` column.

### Changed
- **The panel is Agent Usage.** Its commands are **Show Agent Usage**,
  **Refresh Agent Usage** and **Clear Agent Usage History**, with the same
  ids and settings as before, so nothing changes for whoever uses them. The
  off page says what each agent's reading reads and keeps, each with a
  **Turn On** of its own.
- **Accounts are Claude Code's.** Another agent's requests are in no account,
  the Accounts table's shares are of Claude Code's tokens, and with Codex's
  alone the page has no account filter. The status item, which shows the
  Claude Code session running in the workspace, counts Claude Code's tokens
  of today alone.
- A history of Claude Code's alone is read as fast as in 2.4.0, though every
  read now tells two agents' sessions of one id apart.
- A usage limit that says no reset time is a window a day, not one for every
  refusal the range holds.
- **MiniMax M2.7 and M2.5 are gone**, retired by MiniMax on 18 November
  (platform.minimax.io, read 2026-11-27): a saved choice of either moves to
  MiniMax M3.1 Flash, where MiniMax's plans sent their requests. That makes
  95 models across 13 providers, 58 of them counted with the model's own
  tokenizer.

### Fixed
- **A Refresh asked just as a read ends is a read of its own.** It was
  answered with the read that was ending, and what it asked for waited for
  the next change to a transcript, or the hourly read.
- **A transcript line built to be costly to read no longer stops every
  read of the history.** A line of up to 4 MiB was parsed whole, and one
  nested deep enough took the reading worker's whole memory on the Node a
  remote extension host runs, read after read. A line past 2 MiB, four
  times the longest real one measured, is skipped and counted as too long
  to read.

## [2.4.0] - 2026-11-14

### Added
- **Tokens by account.** Claude Code records, in each session's transcript,
  which Claude account and organization the session is signed in to, by id,
  since version 2.1.318 or so, and again when it is resumed under another.
  A new **Accounts** section splits the tokens by the account each request
  was made with, a session's subagents included, so that a session resumed
  under another account after a usage limit counts under each for its own
  requests; with each one's sessions, tokens and share, and, below it, when
  it was used and in which projects.
  An account is named as Claude Code names it, by its email and, unless it
  is a personal one, its organization, from Claude Code's own configuration
  file: the one it is signed in to now, marked *signed in now*, and every
  one it keeps a list of. The history keeps those names, so an account you
  have since signed out of keeps its name; one never named there is
  *Account 3*, by a number the history gives each account as it first sees
  it, and keeps, and **Name…** gives it a name of your own, kept in a new
  setting, **Claude Code Account Names**, which Settings Sync leaves out
  while LLM Tokenizer is installed in the Default profile, whose settings
  hold it. Labels that would read alike, letters of another script that
  look the same included, as Unicode lists them confusable, end with the
  first digits of what tells them apart: their accounts' ids, and their
  organizations' where one account is there twice. Sessions with no account
  recorded, from before Claude Code recorded it, signed in with an API key
  or through a cloud provider, or whose transcripts Claude Code had deleted
  before this version first read them, are *Not recorded*.
- **One account at a time.** A filter beside the scope narrows the whole
  page to one account, or to the sessions that record none: totals, days,
  models, projects, sessions and usage limits.

### Changed
- **A usage limit is an account's.** Limits reached on two accounts are no
  longer merged into one: each counts under the account that reached it,
  even in a session since resumed under another, and says whose it is while
  the page shows more than one account.
- **Copy Sessions** adds each session's `account`, and both exports' notes
  say which account they hold when one is chosen.
- **Updating reads only what it must.** Picking up the accounts of requests
  read before searches the main transcripts' earlier bytes for owner
  records, and the time of the request after each, alone: on 12.6 GB of
  transcripts, 1.5 s, where reading every file again took 22 s and would
  have rewritten every request.
- **Old copies of the history go.** A version that only adds to the history
  no longer copies all of it first, and once the history is converted, the
  copies earlier versions kept are removed: 371 MB on the heaviest history
  measured. A version that builds part of it anew still keeps the copy it
  started from.

## [2.3.0] - 2026-11-12

### Changed
- **A session shows its active time, not its span.** The Sessions table's
  Span ran from a session's first request to its last, so a session left
  open overnight counted the night: on real sessions, ten times the time
  spent working. Its **Active** column is the time between the session's
  requests in the range, its subagents' included, leaving out every pause of
  over 15 minutes; on the same sessions, in all, it came within 2% of the
  time from each prompt to the last response of its turn. A session's first
  and last request show on hover, and **Copy Sessions** adds
  `active_minutes`.
- **Long lists page sideways.** Sessions, Projects and Usage limits reached
  show ten rows at a time, and a swipe, or the ‹ › beside a list's heading,
  turns a page; the pager says which rows are shown. A sort orders every
  row, not one page's, and starts the new order on its first page, and an
  update keeps the page you are on. Copy Sessions and Export CSV still hold
  every row. Usage limits reached lists the newest first.
- **A session's or a project's tokens name their models on hover**, each
  with its share of them.
- **A history written by a newer version says what to do**: reload the
  window to run that version, or update LLM Tokenizer if it is not
  installed, with a **Reload Window** button, where it only said the history
  was shown but not updated.
- **The model registry, checked again against each provider's documentation
  on 2026-11-12.**
  - Added: Claude Fable 5.2, GPT-6.1 Terra, Gemini 4 Carbon and Tencent's Hy4,
    which are estimated: Hy4's weights are promised but not out.
  - Mistral Large 4 is out of preview, with its open weights, and counts
    exactly with its own tokenizer, checked against Hugging Face's own
    implementation.
  - Deprecated by their providers, and kept until they are shut down: GPT-5
    and o3 (11 December), GPT-4o, GPT-4o mini and GPT-4.1 (14 January),
    GPT-5.1 and GPT-5.3 Codex (1 April), Claude Sonnet 4.5 (30 November),
    Gemini 2.5 Pro and 2.5 Flash (routed elsewhere from 1 December), Mistral
    Large 3 and Medium 3.5 (30 April), MiniMax M2.7 and M2.5 (18 November),
    Kimi K2.7 Code and K2.6 (by the end of December), and Hy4 preview (7
    December). Each goes at the first release after its date, a saved choice
    moving to the replacement its provider names.
  - Gemma 4's checkpoints no longer share one tokenizer: Google took each
    small one's glitch tokens out of its own file. Gemma 4 E4B, and Gemini
    3.1 Pro and Flash-Lite, which Google's SDK counts with E4B's, now count
    with the new file; 31B and 26B-A4B keep theirs. Only text holding one
    of those tokens counts differently, and the first count with either
    downloads it again.
  - Kimi K3.1 Pro's weights are out, and its tokenizer is K3's byte for
    byte, as Moonshot said.
  - A saved `grok-4-fast` or `grok-4.1-fast`, which an earlier version
    called invented (`grok-4-fast` is a real xAI id), moves to Grok 4.3,
    which serves both families since xAI retired them in May.

  That makes 97 models across 13 providers, 60 of them counted with the
  model's own tokenizer.

### Fixed
- **A Claude model recorded under its dated id is named as that model.**
  Claude Code records Haiku 4.5 and Opus 4.5 as `claude-haiku-4-5-20251001`
  and `claude-opus-4-5-20251101`, which the usage panel showed as such, and
  the status item with no share of their window.

## [2.2.1] - 2026-10-25

### Changed
- **The LLM Tokenizer T shows wherever Claude Code's VS Code extension is
  installed**, rather than only while Claude Code usage is on. Clicked while
  the feature is off, it opens the page that says what turning it on reads
  and keeps, which now has **Turn On**: nothing is read until then. To hide
  the T, right-click the editor's title bar and choose
  **Hide 'Show Claude Code Usage'**.
- **While Claude Code's records are read, the panel says so.** A first
  import takes a while on a large history, and meanwhile its totals showed
  as the whole history, then grew. The panel now says how many of the files
  it has gone through and marks every total `≥` until it is done, and says
  so as well while another window reads them.
- **The total's line says how much of it is cache reads.** Claude Code
  sends the whole conversation again with every request, so a single prompt
  that makes dozens of model calls processes tens of millions of tokens.
  Every share on the page is written one way, cut rather than rounded up, so
  the line and the bars below it always agree, and 99.6% is never all of it.
- **The Claude Code usage history is about half the size**: each
  transcript's path is kept once, rather than in every request read from
  it. The first window of this version to open the history converts it, in
  a few seconds on a large one, and keeps a copy of the old one beside it,
  which **Clear Claude Code Usage History** removes. A window still running
  2.2.0 stops reading and says to reload.
- **The model registry, checked again against each provider's documentation
  on 2026-10-25.**
  - Removed, as OpenAI shut them down on 23 October: o4-mini, GPT-4 Turbo
    and GPT-3.5 Turbo. A saved choice moves to the substitute OpenAI names:
    GPT-5.6 Terra for o4-mini and GPT-3.5 Turbo, GPT-5.6 Sol for GPT-4
    Turbo.
  - MiniMax M3.1 Flash is out of preview and counts exactly, with M3's
    tokenizer. A saved choice of the preview, or of the retired M2.1 and
    M2, moves to it.
  - Added: Kimi K3.1 Pro, and Muse Spark Open 816B-A42B, Meta's open
    weights of Muse Spark, both counted exactly after a one-time download.
  - A retired Claude 3 model saved by an older version moves to the newest
    of its line, as Anthropic suggests, and Gemini 2.0 Flash to 3.6 Flash,
    as Google does, which is estimated.

  That makes 93 models across 13 providers, 59 of them counted with the
  model's own tokenizer.
- **The VSIX is less than half its former size**: it ships one tiktoken
  encoding rather than three. Nothing uses cl100k_base any more, and gpt-oss
  counts with o200k_base, which gives every text the count gpt-oss's own
  o200k_harmony does.

### Fixed
- **Turning Claude Code usage on, on Windows, could fail, then work a few
  tries later.** Windows refuses a file for a moment while another program
  has it open, an antivirus for one, and a window that met such a refusal
  while setting up the history failed, or deleted the history it had just
  made. Refusals are waited out now, and a cleanup that fails no longer
  undoes the setup.
- **A failure that clears by itself no longer shows as failing for an
  hour.** A read that finds the history busy, a file refused for a moment
  or its worker stopped is tried again after 5 and 30 seconds, then 2 and 10
  minutes, and shows as failing only once a retry has failed too.
- **The status item no longer waits for a whole first import**, nor a minute
  after it, before it shows the running session's context.
- **A range picked while the panel was updating** could show its button
  pressed over the figures of the range before, for a moment.
- **Moving the cursor or switching back to a tab no longer recounts an
  unchanged document**, which held up every count queued behind it.
- **Forgetting changed files no longer stalls the window.** After a checkout
  or a formatter run touching thousands of files, each one forgotten cost a
  walk of the whole count cache on the extension host's thread, which every
  extension in the window shares: 7.5 seconds or more for 5,000 files in a
  35,000-file workspace.
- **Loading a downloaded tokenizer no longer holds up the editor.** The
  tokenizer worker parses it now, where the extension host did, and the
  extension host keeps no copy of it, which came to 44 MB for Gemma 3's.
- **A gitignored symlink to a counted file**, a bazel-out tree's for one,
  took that file out of the workspace total when it was listed first, and
  rescans no longer resolve and stat every file of a gitignored tree such as
  a `.venv` before skipping it.
- **With a downloadable model whose tokenizer is not downloaded, rescans
  keep the estimates** rather than read every file again.
- **With `statusBarDisplay` set to `file`, the workspace is no longer
  scanned** for a total the status bar never shows.
- **Count Tokens names the model it counted with**, even when the model
  changes while it counts, and changing `defaultModel` takes the previous
  model's total off the status bar at once, as picking one from the status
  bar does.
- **Counting a folder counts a symlinked file once**, as the workspace total
  does.
- **The summary names the language of a Dockerfile, a Makefile** and other
  files that give it by name, and its copied and exported note on files not
  listed uses the page's number format, whatever the system's locale.
- **Only `true` turns Claude Code usage or its status item on**: `"false"`
  written as a string turned them on.
- **What Claude Code usage keeps is listed in full** in its setting's
  description and on the page that turns it on, as in the README: 2.2.0
  left out the window's process id, which each import writes, and each
  transcript's size and file id.
- **A tokenizer cleared in another window is not downloaded again unasked**
  when this window's tokenizer worker restarts, nor still reported as
  downloaded.

### Internal
- When the usage history fails, the log gives SQLite's result code and its
  own text for it, and still never the error's message.
- A backup made before the history is converted is made whole or not at
  all, and a later change of the transcript parser keeps the requests of
  lines Claude Code has since removed from a transcript.
- The README's and the manifest's model counts are checked against the
  registry.

## [2.2.0] - 2026-10-20

### Added
- **Claude Code usage, off by default.** How many tokens Claude Code
  processed, read from the session records it keeps on your machine. Turn on
  **Enable Claude Code Usage**, then run **Show Claude Code Usage**, or
  click the LLM Tokenizer T at the top right of an editor.
  - The panel shows today, 7 days, 30 days or the whole history, for all
    projects or this workspace: tokens processed by category and by day,
    models, delegated work, effort, projects, sessions, the usage limits
    reached, and diagnostics.
  - **Show Claude Code Usage in Status Bar** shows how full the context of
    the session running in this workspace is, in the window Claude Code's
    own rules give the model, the organization's managed settings included.
  - **Export CSV** gives every count a hand-made cost calculation needs, per
    day and model, apart by speed, where each request ran and its prompt
    size, which the price depends on too, and no prices.
  - Each request is counted once, from its most complete record: Claude Code
    writes a line per streaming update, and summing them would count about
    twice the tokens.
  - Kept, in a database in this extension's storage: each request's token
    counts, model, effort, speed, where it ran, time, ids and Claude Code
    version; the folder
    each session started in; compactions' sizes and the usage limits
    reached; which transcripts were read and how far; and this machine's
    name, which each import writes. Prompts, responses, thinking and tool
    contents are never kept, and nothing is sent anywhere. **Clear Claude
    Code Usage History** removes it, and leaves nothing of it readable on
    disk. The README lists everything kept.
  - Every setting is machine-scoped, so a repository's own settings cannot
    turn it on; in a dev container, the container's settings can.
  - A history written by a later version of LLM Tokenizer opens read-only in
    this one.
  - It needs the editor's `node:sqlite`, which every VS Code this version
    supports has; an editor without it is told why nothing shows. Tested on
    VS Code 1.141.0 on Windows, Linux and macOS, and on 1.105.0, the oldest
    this version accepts, on Linux and macOS.
  - **Before going back to 2.1.2:** its Clear Downloaded Tokenizers deletes
    this extension's whole storage, and this history with it.

### Changed
- **The extension's pages show the logo's T in their tabs**, the token
  summary as well as Claude Code usage, rather than a blank page.
- **The model registry, checked again against each provider's documentation
  on 2026-10-20.**
  - Added: Gemini 4 Argon, estimated, as Google's SDK maps it to no
    vocabulary.
  - Gemini 3.5 Flash and 3.7 Flash are not shut down, but Google routes
    their requests to 3.6 Flash and 3.8 Flash, so a saved choice of either
    moves to its successor, which is estimated.
  - MiMo V2.5 Pro and V2.5 move to V2.6 Pro and V2.6 Flash: Xiaomi has
    routed them there since 14 October, and retires both on 21 October.

  That makes 96 models across 13 providers, 61 of them counted with the
  model's own tokenizer.
- **Tokenizers are downloaded from one commit of their repository**, the one
  this version names, rather than from whatever its main branch holds, and
  each file is checked against its hash when it is downloaded and whenever
  it is read. A change upstream no longer changes a count shown as exact,
  and a cached file that is not the one named is not used: it is downloaded
  again, where downloads are allowed.

### Fixed
- **The token summary's Copy and Export CSV guard spreadsheet formulas
  alike.** Copy had no guard, so a file named `+x.ts` pasted into a
  spreadsheet as a formula, and Export CSV looked only at a name's first
  character, so one with a space, an invisible character or a full-width
  sign before its `=` was exported as one. Both now look past those, read
  compatibility forms as the plain signs, and guard a leading `"` as well.
  The page's content security policy also forbids form posts and a base
  URL.
- **Clear Downloaded Tokenizers deletes only the tokenizers.** It deleted
  the extension's whole storage directory, not just the tokenizers in it.
- **Changing an unrelated setting rescanned the whole workspace.** Turning
  `downloadTokenizers` on or off, for one, recounted every file. Only the
  four settings that change a count or the display do that now, and turning
  downloads on starts the current model's download straight away rather
  than at the next reload.
- **The summary page works from the keyboard.** Sorting a column and
  opening a file took a mouse. The column headers and the file names are
  buttons now, the sorted column tells a screen reader which way it is
  sorted, and the context meter announces its value.

### Internal
- The bundles that ship are listed once, in `scripts/bundles.mjs`, which
  the build, the third-party notices and the dependency audit all read. A
  bundle added to the build alone would otherwise have shipped packages
  that neither check saw.
- The test host keeps away from the developer's own profile and home.
  Every test configuration gets a user-data directory of its own, skips
  the login shell's environment, and points `CLAUDE_CONFIG_DIR` at a
  fixture, and the F5 entry point refuses to run if it points anywhere
  else.
- The suite also runs on VS Code 1.105.0, the oldest version
  `package.json` accepts: `npm run test:floor` locally, and on Linux in CI
  and before every release.
- CONTRIBUTING's layout and commands cover what exists now, and its
  changelog rule matches the dated sections this file uses.
- `WorkerHost` takes a heap limit and a worker's `workerData`, can let a
  worker go without being disposed, and resolves its stop once the thread
  has ended. It gives up on a request when the worker goes silent, no
  longer when it is slow: any message from the worker restarts every
  request's wait. The registry records the window Claude Code gives Opus
  4.6 and Sonnet 4.6 without their `[1m]` variant.
- Under test, the extension keeps the usage history in a folder of its
  own, emptied as each run starts.
- The Claude Code usage feature is a bundle of its own, `out/usage.js`,
  loaded only once the feature is on or one of its commands runs. Off, it
  adds nothing measurable to activation: within 0.1 ms of the code before
  the feature, on Node 26.3 and on VS Code 1.105 and 1.141.

## [2.1.2] - 2026-10-09

### Added
- **Fifteen models released, or found missing, since the September registry
  check.**
  - Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5.
  - GPT-6.1 Sol, GPT-6 Sol and GPT-6 Luna.
  - Grok 4.7.
  - Gemma 4 26B A4B.
  - DeepSeek V4.1 Flash.
  - Mistral Large 4 (preview).
  - Qwen3.7-Flash.
  - GLM-5.3-FlashX.
  - MiniMax M3.1 Flash (preview).
  - MiMo V2.6 Pro and V2.6 Flash.

  That makes 99 models across the same 13 providers, 64 of them counted
  with the model's own tokenizer.

  Haiku 5.5 is estimated with Claude's current-tokenizer ratio rather than
  Haiku 4.5's, because Anthropic says the same text counts about 30% more
  tokens on it. The new GPT-6 models are estimated for the same reason as
  GPT-6 Astra: OpenAI has published no encoding for them. The Mistral
  Large 4 and MiniMax M3.1 previews have no published tokenizer, so they
  are estimated, with their family's measured ratio, until one ships.

### Changed
- **MiniMax model ids now use the capitalisation the API documents.**
  `minimax-m3` is now `MiniMax-M3`, and so on, because that is the only
  form MiniMax's own documentation uses. A saved choice migrates by itself,
  without a notice, since the model has not changed. An old id in the
  `defaultModel` setting keeps working, though VS Code flags it until it is
  updated.
- **Estimated models use a measured ratio wherever a close relative
  publishes a vocabulary.** Each is that vocabulary's characters per token
  on this repository's own code and docs, rounded down, which puts the
  total for those files slightly high. A single file can still read low,
  by up to a third.
  - Gemini 3.8, 3.7 and 3.6 Flash and 3.5 Flash-Lite now use Gemma's
    ratio, so their estimates rise by about 11%. The old figure had never
    been measured and undercounted by about 9%, which is the direction that
    says a prompt fits when it does not.
  - Qwen3.7-Max and Plus and Qwen3.6-Plus now use the open Qwen3.6
    vocabulary's ratio, so their estimates drop by about 5%. The new
    Qwen3.7-Flash uses it too.
  - GLM-5-Turbo uses the GLM-5 vocabulary's ratio, the MiniMax M3.1 Flash
    preview M3's, and the Mistral Large 4 preview Tekken's.
  - Claude Opus 4.6, Sonnet 4.6 and earlier now use 3.3 characters a token
    instead of 3.4, so their estimates rise by about 3%. Against the newer
    tokenizer's 2.5, 3.4 implied a gap of 36% in token count, past the 35%
    Anthropic gives as the most; 3.3 puts it at 32%, near Anthropic's
    typical 30%.

  The downloadable Gemini, Gemma and Qwen models show the same estimates
  until their vocabulary arrives. The other downloadable models keep the
  placeholder they show before their download: a ratio below the one their
  vocabulary measures, so that count reads high.
- **DeepSeek V4 Flash has been replaced by V4.1 Flash.** DeepSeek retired
  V4 Flash on 10 September and routes its id to V4.1 Flash
  (`deepseek-flash`), which has a tokenizer file of its own. A saved V4
  Flash choice migrates to it. V4 Pro's limit is now 1,048,576, the
  figure in DeepSeek's API reference.
- **Mistral Medium 3.5 and Small 4 download their own tokenizer.** They had
  shared Large 3's. That file counts ordinary text the same way, but it
  counts Mistral's control strings differently: `[MODEL_SETTINGS]` came to
  6 tokens instead of 1. One extra download of about 17 MB covers both
  models.
- **Qwen3.8-Max is now counted exactly, and GLM-5-Turbo is now estimated.**
  - Qwen documents Max as the official version of its open Qwen3.8
    checkpoint, whose tokenizer the registry already used for Qwen3.8-Flash.
  - Zhipu publishes no tokenizer for GLM-5-Turbo and says nothing about
    which vocabulary it shares, so calling it exact was an assumption.

### Fixed
- **A crashed tokenizer worker could take its replacement down with it.**
  When the worker died, its exit arrived after the next count had already
  started a replacement, and the extension threw the replacement away. That
  count came back as an estimate. The replacement thread was left running,
  outside anything the extension could stop. It held whatever vocabulary
  it had loaded, which for the larger ones is over 100 MB.
- **A worker that failed as it started was restarted for every file.** A
  scan of 50 files started it 50 times, and each attempt ended in an
  estimate anyway. After three failures within a minute, counts now go
  straight to the estimate until the worker can be restarted. A scan no
  longer logs one error per file.
- **Counts in the billions read as thousands of millions.** A billion tokens
  showed as "1000.0M". They now read "1.0B".
- **The extension's description said Claude was counted exactly.** It never
  was: Anthropic publishes no tokenizer for a current Claude model, and
  since 2.0 every Claude count has been labelled as an estimate. The description now says which models
  are estimated: Claude, Grok, GPT-6 and a few others.

### Internal
- The checks that every contributed command is registered, and that every
  setting reads back with its declared type, now take the manifest as their
  list instead of a hand-written one. They also catch a default of the
  wrong type and a default outside its own enum. 174 tests.
- The integration suites no longer depend on the order the test runner
  finds them in. A log channel disposed while it was still opening stayed
  registered but closed, so every later channel of the same name threw,
  failing whichever suite ran next; the tests now share one channel per
  suite, or use a stand-in.
- Working notes in `.notes/` are no longer linted. Three comments that
  described the runtime and Llama's special-token baseline wrongly are
  corrected, and so are those on which Meta repositories are gated, on
  vocabulary sizes and the memory they take, on DeepSeek V4.1's added
  tokens, and on which Claude models use the newer tokenizer.
- CONTRIBUTING now says when an API model may use an open checkpoint's
  vocabulary, and how a heuristic ratio is measured.

## [2.1.1] - 2026-09-04

### Added
- **Fourteen models released since the August registry check.** GPT-6 Astra,
  Claude Fable 5.1, Gemini 3.8 Flash and 3.7 Flash, Grok 4.6, Meta's Muse
  Glimmer 30B, the Qwen3.8 family (Max, Flash, 27B, 2.4T-A95B), GLM-5.3 and
  GLM-5.3-Flash, MiniMax M2, and Tencent's Hy4 preview. 85 models across the
  same 13 providers.

  GPT-6 Astra is the one OpenAI model here that is **estimated rather than
  exact**. OpenAI documents no encoding for it and `tiktoken`'s own model table
  stops at `gpt-5`, so counting it with o200k_base would be a guess presented as
  an exact number. It moves to exact the moment that mapping is published.

  Two verified-real models are deliberately absent: Claude Mythos 5.1 and
  GPT-5.6 Cyber are both behind approval-only access programmes, and each counts
  identically to a sibling already in the list.

### Fixed
- **The workspace total did not refresh when anything wrote to the disk from
  outside the editor.** A coding agent editing files, a `git checkout`, an
  `npm install`, a formatter run from a terminal — none of them updated the
  count, which sat on its old number until some unrelated save happened to
  trigger a rescan.

  The three file events the extension listened to are documented in VS Code's
  own API as *not* firing for changes made on disk by another application, so a
  comment claiming they made a branch switch cheap was describing an
  optimisation that never ran. There is now a `FileSystemWatcher`, filtered so
  `.git`, `node_modules` and build output cannot keep a scan re-arming, and the
  scan debounce has a ceiling — under continuous churn it used to be pushed back
  indefinitely and simply stopped happening.
- **A file containing a special-token literal silently degraded the whole
  workspace to an estimate.** Any file holding `<|endoftext|>` — a prompt
  template, a `tokenizer_config.json`, a fine-tuning dataset — made the
  tokenizer throw, and the failure was invisible: the count fell back to
  characters ÷ 3.8, and because the scan folds exactness across files, one such
  file relabelled an entirely exact workspace as approximate.
- **`hunyuan-hy3` was never a Tencent model id.** It appears on none of
  Tencent's model tables, on either their international or their China
  documentation. The real id is `hy3`, and its usable input limit is 196,608 —
  not the 262,144 that was recorded.
- **Mistral's ids were the marketing names, which its API does not accept.**
  `mistral-large-3`, `mistral-medium-3.5` and `mistral-small-4` are now
  `mistral-large-2512`, `mistral-medium-3-5` and `mistral-small-2603`, and their
  context limit is 262,144 rather than 256,000 — Mistral's "256k" is binary.
- **Qwen's limits were the advertised windows, not the usable input caps.**
  Model Studio publishes both; the registry now records the input cap it always
  said it recorded (991,808 rather than 1,000,000, 260,096 rather than 262,144).
- **MiMo V2 Flash was retired.** Xiaomi took the V2 series offline on
  2026-06-30 and has routed it to V2.5 since 2026-06-18.
- **A slower older count could overwrite a newer one in the status bar**, and
  stay there. The file count now carries the same generation guard the project
  scan has. It also snapshots its model, so switching model mid-count can no
  longer render one model's number under another's name, limit and colour.
- **A selection change in a non-active editor cancelled the pending update** for
  the editor being typed in, rather than delaying it — so with the same file
  open in a split, the count stopped moving.
- **A transient tokenizer failure was cached as an estimate forever** for
  bundled models, which emit no download event to invalidate it.
- **SVG files were treated as binary** and excluded from every total, though
  they are XML text and count perfectly well.
- **A file with a `.constructor` or `.__proto__` extension crashed the summary.**
  The language lookup walked `Object.prototype` and returned a function where a
  name was expected.
- **A truncated or non-vocabulary download could be cached and trusted.** A rank
  table cut short at the end still parses, and a captive portal answering 200
  with HTML was written to disk as a vocabulary; both are now rejected on
  arrival.
- **A worker crash while re-sending a vocabulary permanently disabled exact
  counting** for that model, defeating the crash recovery it was meant to use.
- **Clearing downloaded tokenizers left an in-flight download running**, which
  repopulated the cache the user had just been told was empty.
- **Copy and Export CSV silently emitted only the first 1,000 files.** The page
  disclosed the cap; the exports did not.
- **A nested workspace root excluded by the outer root's `.gitignore`** was
  dropped from the workspace total entirely, even though the user had added it
  by name. Symlinked trees are also counted once now, as the folder count
  already did.
- Two windows downloading the same tokenizer shared one scratch file, so one
  could rename the other's half-written download into place.
- `formatNumber` rendered totals between 999,950 and 999,999 as `1000.0K`.
- Packaging failed on any checkout path containing a space or a non-ASCII
  character, because a URL path was used where a filesystem path was needed.

### Changed
- **Publishing to both marketplaces is now re-runnable.** A transient failure
  publishing to one registry skipped the other *and* the GitHub release, and
  re-running could not recover — the registry that had succeeded rejected the
  duplicate and failed the job again. Both publishes are idempotent now and
  neither depends on the other's outcome.
- **CI's dependency audit actually audits something.** It ran with `--omit=dev`
  against a project whose every dependency is a devDependency — the three
  libraries that ship are compiled into the bundle — so it could only ever
  report zero. It now gates on the packages esbuild actually inlines, derived
  from the same scan that produces the third-party notices, and reports
  advisories in the build and test tooling without blocking a release on them.
- **Dependencies moved to current releases**, including gpt-tokenizer 4, which
  produces every exact OpenAI count. Counts were compared across all three
  shipped encodings before adopting it — over this project's own sources plus
  empty, CJK, emoji, whitespace, byte-order-mark and special-token inputs — and
  are unchanged. `@types/vscode` is pinned to the `engines` floor rather than
  raised: a caret range let it resolve past the API version the extension
  declares it supports.
- The default model is pinned to one constant that the manifest is generated
  from, rather than being whichever model happens to be first in the registry.
  It is deliberately the newest model that can be counted *exactly*.

## [2.1.0] - 2026-08-08

### Added
- **Kimi is counted exactly.** Moonshot publishes a tiktoken rank table instead
  of a `tokenizer.json`, which no loader here could read, so the whole family
  was estimated. K3, K2.7 Code and K2.6 now use Moonshot's real vocabulary —
  and because the rank file is byte-identical across the family, one download
  covers all three.

  Moonshot's pre-tokenizer uses four constructs JavaScript does not have, so
  it had to be translated. One of them is `\s` itself: to the reference engine
  that means `\p{White_Space}`, which is not the set JavaScript understands by
  the same name — U+0085 belongs to one and U+FEFF to the other. The
  translation was checked against the reference implementation both ways:
  identical splits on 26 cases, and identical counts on 28 spanning Latin, Han,
  Kana, Hangul, Cyrillic, emoji, contractions and source files. It needs a
  recent JavaScript engine; on an older one Kimi simply stays an estimate
  rather than failing.

  One known gap, measured rather than assumed: text containing U+FEFF *away
  from the start of a file* counts about one token low per occurrence. The
  underlying engine looks byte ranges up by way of a string, through a decoder
  that drops a leading byte-order mark, and no shape of the rank table avoids
  it — the two obvious alternatives were tried against a byte-exact port of the
  reference algorithm and both count more cases wrong, not fewer. A mark at the
  start of a file is removed when the file is decoded, so the common case never
  reaches the tokenizer, and ordinary text is unaffected.
- **The multi-file summary is now a dashboard.** Counting a folder answers the
  question you actually had — *what is eating my context?* — instead of only
  *how much is it?*
  - The total leads as a headline figure, with context use as a filled meter
    that turns amber past 80% and red past 100%.
  - **Where the tokens are**: a ranked breakdown by folder. The old tree was
    ordered by name, so the folder eating half your context looked like every
    other row.
  - **By language**: the same breakdown by file type.
  - The file list is a sortable, filterable table, with a button to copy it or
    export it as CSV.
- Paths are shown relative to what the selection shares, so counting one deep
  folder no longer repeats the same long prefix on every row.

### Changed
- The summary's colours come entirely from VS Code's own theme tokens, so the
  panel follows the editor into any theme, high-contrast ones included.

### Fixed
- **Nested workspace roots were counted twice.** A workspace holding both
  `/repo` and `/repo/packages/web` walked the nested subtree once under each
  root, so its tokens landed in the project total twice — and could push the
  status bar to an amber or red the project had not actually reached. Only the
  outermost roots are walked now, which covers every file exactly once.
- **The summary's meter could contradict itself.** The percentage was rounded
  while the wording beside it was not, so a count at 99.7% of the limit read
  "100% — Approaching the … limit", and one at 79.99% showed "80%" with none of
  the warning styling. The figure is truncated now, so it can never claim a
  threshold the caption has not crossed.
- **A torn write left a wrong tokenizer on disk for good.** A rank table is
  parsed line by line, so one cut short by a crash or a full disk still yielded
  a plausible table — a shorter, wrong one, read back as *exact* on every count
  from then on. Downloads are now written beside their target and renamed, so
  the target either does not exist or is whole. A table with a gap in its ranks
  is rejected outright rather than counted from.
- **The summary could meter the wrong model's limit.** A multi-file count
  snapshots the model it started with, but the meter read whichever model was
  current when the run finished, so switching model mid-count showed one
  model's limit under another's name.
- **Clearing the cache could be undone by a download already in flight.** The
  download finished after the clear and put its result back, leaving counts
  exact and the download command answering "already downloaded" immediately
  after the cache was reported empty.
- **A tokenizer that failed to build broke every later count.** The worker
  recorded the vocabulary before building it, so a malformed one stayed in the
  map and every subsequent count re-entered the same failing constructor
  instead of falling back to the model's estimate.
- **Exported file lists trusted the file names in them.** A path can contain a
  tab or a newline, which shifted or split rows in the copied list; and a CSV
  cell beginning `=`, `+`, `-` or `@` is a live formula to a spreadsheet, so a
  file named `=cmd|…` became executable content on opening the export. Both are
  neutralised.
- **A legacy id in `defaultModel` silently disabled the setting.** A stored
  model is how the extension knows you have picked one. Resolving a renamed id
  from the *setting* wrote one anyway, so on the first activation after
  upgrading, anyone who had set `defaultModel` from the old dropdown was
  recorded as having chosen a model they never chose — after which their
  setting was ignored for good and editing it did nothing. 41 of the 69 ids
  that dropdown offered are renamed today. Only a saved choice is migrated now;
  a legacy id in the setting still resolves, it just no longer counts as a
  decision you made.
- **A large open file could hang the editor.** Folder scans skip files over
  10 MB, but a file open in the editor is already in memory and went to the
  tokenizer whole — 8.5 seconds and a 3.3 GB spike for a 30 MB file on a
  downloaded tokenizer, repeated as you typed. The same cap now applies
  wherever text reaches the tokenizer, and past it the count is shown as an
  estimate.
- **Every folder count opened another summary tab.** Ten counts left ten
  panels, each holding its rendered page and its own live message handler.
  Counting again reuses the one panel and brings it forward.
- **Cancelling a tokenizer download reported it as a failure**, with an error
  notification and a button offering to show the log.

### Internal
- The aggregation behind the summary is pure and separately tested, and the
  downloaded-vocabulary path is now one code path serving two published shapes.
  The suite is up to 150 tests.
- Every dependency is compiled into the shipped bundle, which drops the
  upstream licence comments, so `THIRD-PARTY-NOTICES.md` now reproduces them
  and ships in the VSIX. It is generated from what esbuild actually inlines,
  and CI fails if it drifts.

## [2.0.1] - 2026-08-03

### Fixed
- **The context-limit warning was unreadable on light themes.** Over the limit,
  the status bar showed white text on the ordinary background — VS Code
  registers `statusBarItem.errorForeground` as plain white for every theme,
  because it is meant to sit on the matching red background, and only the
  foreground was being set. The status bar now sets the background instead and
  lets VS Code pick a foreground that stays readable, so an over-limit count
  reads as a red badge and an approaching one as amber, on any theme.

## [2.0.0] - 2026-08-02

A correctness and accuracy release. Counts that were silently wrong are now
either exact or visibly marked as estimates.

### Added
- **Exact tokenization for ~50 models.** Special tokens are excluded, so a
  tokenizer that prepends a beginning-of-sequence marker (Mistral's does) no
  longer adds one token to every file. OpenAI models use OpenAI's own BPE,
  bundled and offline. Llama, Gemma, DeepSeek, Qwen, Mistral, GLM, MiniMax,
  MiMo and Hunyuan use the model's real `tokenizer.json`, downloaded once from
  Hugging Face and cached on disk. No file contents ever leave your machine.
- **Estimates are labelled.** Models with no public tokenizer — Claude, Grok,
  and a few closed-weight models — show `≈` and explain why in the tooltip.
- `llm-tokenizer.enableProjectScan` turns workspace-wide counting off on very
  large repositories. Per-file and per-folder counting keeps working.
  Proposed by [@tivnantu](https://github.com/tivnantu) in #1.
- `llm-tokenizer.downloadTokenizers` controls the one-time tokenizer download.
- Commands to download the exact tokenizer for the current model and to clear
  the download cache.
- An **LLM Tokenizer** output channel, replacing `console.log`.

### Fixed
- **Multi-root workspaces never produced a project count.** The `.gitignore`
  was anchored to the first folder while the search covered all of them, so any
  file in a second root threw and aborted the scan for the rest of the session.
- **The whole `.git` directory was being counted.** Supplying an explicit
  exclude to `findFiles` replaces VS Code's defaults, so `.git` was traversed
  and loose git objects were tokenized as text.
- **Switching models kept showing the previous model's numbers.** The cache was
  keyed on path and mtime only, so it never invalidated on a model change.
- **`llm-tokenizer.defaultModel` did nothing.** It was documented and offered
  69 values in the settings UI, but no code read it.
- **A crashed tokenizer worker hung every count forever.** Pending requests are
  now rejected, the worker restarts, and requests time out.
- The worker thread and its rank tables leaked on every window reload.
- Concurrent workspace scans could overlap, with the older one overwriting the
  newer result.
- Directory patterns in `.gitignore` (`build/`) no longer match, so ignored
  trees were walked in full.
- Symlinked files and directories were silently dropped from every total. A
  directory reached through a symlink is now counted once, not once per path
  that reaches it — `docs/latest -> ../v2` used to count that tree twice.
- A deleted file mid-scan discarded all work completed so far.
- Very large files are skipped instead of exhausting memory.
- Changing a setting now takes effect immediately.
- Selecting a folder and a file inside it no longer double-counts the file.
- `.git/info/exclude` is honoured alongside the root `.gitignore`.
- Counting a file that belongs to no workspace folder reported a total of zero;
  it was being dropped before it was ever read.
- Counting an unsaved or untitled editor reported an error; it now counts what
  is on screen rather than what is on disk.
- Switching model during a multi-file count mixed two models' numbers into one
  total. The model is fixed for the duration of an operation.
- "Download Exact Tokenizer" said nothing at all when the download failed —
  offline, behind a proxy, or on a gated repository it was indistinguishable
  from a broken command.
- Binary files without a known extension — `.dat`, `.pack`, a renamed binary,
  anything extensionless — were tokenized as text. Content is now sniffed too.
- In a multi-root workspace, files with the same relative path in two roots
  collided into one row in the summary, showing one file's count under a total
  that included both.
- The summary's Skipped and Ignored sections capped their listings at 1,000 but
  reported the capped number as the total, contradicting the count directly
  above them. Both now show the true total and disclose what they left out.
- A summary with nothing to count said "No file matches that filter" when no
  filter had been typed.
- **"Clear Downloaded Tokenizers" only cleared half of it.** The worker kept
  its parsed vocabulary, so counts stayed exact until the next reload and the
  download command reported nothing left to fetch — while a rank table's worth
  of memory stayed resident.
- The model picker labelled every non-estimated model "exact", including ones
  whose vocabulary had not been downloaded, contradicting both the settings
  dropdown and the `≈` in the status bar.
- The summary rendered one row and one click listener per file and held them
  for the lifetime of the window. Listings are capped at 1,000 entries, largest
  first, with the omission stated; totals still cover every file.
- **Progress during a multi-file count now means something.** It reported per
  *selected item*, so right-clicking a single folder of 5,000 files showed
  "1/1: foldername" and then sat motionless for the entire scan. Files are
  discovered first — a cheap pass — and the count then reports "1,234 of 5,678
  files" against a real total.

### Security
- The summary view escaped nothing. A file named `<img src=x onerror=…>.ts`
  — a legal name on macOS and Linux — executed script in the webview. All
  workspace-controlled values are escaped, a strict Content-Security-Policy
  with a per-render nonce is applied, and the webview may now only ask to open
  files it actually listed.

### Changed
- **The model list was rebuilt against live provider documentation.** Several
  models that shipped in 1.3.0 never existed (`grok-4.2`, `grok-4.1-fast`,
  `grok-4-fast`), several ids were in a format their provider does not use
  (every Anthropic entry), and many context limits were wrong — `gpt-5.5` was
  listed at 200K against a 1,050,000 window, which is 922K once its 128K of
  output is reserved. Removed and renamed ids are migrated
  automatically on first run.
- Context limits are now the **usable input** limit rather than the advertised
  window, so the 80% warning fires at a number that means something.
- Token counting is **~50× faster** and the extension no longer opens every
  file in the workspace as a text document during a scan.
- The packaged extension is bundled and ships no dependency tree: **~10 MB →
  2.6 MB**.
- Status bar uses themed icons instead of emoji.
- Declares `untrustedWorkspaces` support, so it no longer disables itself in
  Restricted Mode.
- The icon was a JPEG named `.png` at 1024×1024; it is now a real 256×256 PNG.
- Minimum VS Code version is now 1.105 (was 1.85), for the logging and status
  bar APIs this release uses.

### Internal
- A test suite: 89 tests running in a real VS Code instance, written against
  the specific defects fixed above.
- ESLint and the type checker run again, and the suite runs in CI on Linux,
  Windows and macOS.
- The settings dropdown is generated from the model registry, so the two can no
  longer drift.

### Removed
- Models that were retired by their providers or that never existed. Each has a
  migration entry, so an affected setting is moved to the nearest live model
  with a one-time notice.

## [1.3.0] - 2026-05-02

### Added
- **30+ New AI Models**: Comprehensive model registry update across all major providers:
  - **OpenAI**: GPT-5.5, GPT-5.4, GPT-5.3 Codex, GPT-5, o3, o3-pro, o4-mini
  - **Anthropic**: Claude Opus 4.7, Claude 3.7 Sonnet
  - **Google**: Gemini 3.1 Pro
  - **xAI**: Grok 4.3, Grok 4.2, Grok 3
  - **DeepSeek**: DeepSeek R1, DeepSeek V3.1, DeepSeek V4 Pro, DeepSeek V4 Flash
  - **Meta**: Llama 4 Scout, Llama 4 Maverick, Llama 3.3
  - **Mistral**: Mistral Large 3, Mistral Small 4
  - **Alibaba**: Qwen3, QwQ 32B, Qwen 3.5, Qwen 3.6 Plus
  - **Moonshot**: Kimi K2.6 (256K context)
  - **MiniMax**: MiniMax M2.7 (204,800 context)
  - **Zhipu**: GLM-5, GLM-5.1

### Changed
- Updated extension description to reflect 60+ supported models
- Updated README with professional badge banner and full model table

## [1.2.1] - 2026-02-28

### Added
- **Performance Improvements (Web Worker)**: Token counting is now fully offloaded to Node.js `worker_threads` to ensure the VS Code UI (main thread) never freezes or stutters even when processing massive 100MB+ files or counting tokens across large workspaces.

### Fixed
- **Selection Counting**: Fixed an issue where using "Count Tokens" from the context menu on a selected block of text incorrectly counted the entire file instead of the selection.

## [1.2.0] - 2026-02-28

### Added
- **.gitignore Support**: The extension now automatically excludes files matching the project's `.gitignore` rules from both workspace-wide and folder-level token counting, providing much more accurate results.
- **Gitignore Setting**: Added a new VS Code setting (`llm-tokenizer.ignoreGitignoredFiles`) to toggle this behavior (enabled by default).
- **Ignored Files UI**: The Multi-file Token Summary webview now includes a dedicated "Ignored Files" section to clearly show which files were skipped due to `.gitignore` rules.
- **New AI Models**: Added support for the latest models including:
  - Anthropic: Claude 4.6 Sonnet, Claude 4.6 Opus
  - MiniMax: MiniMax M2.5

## [1.1.0] - 2026-02-04

### Added
- **Context Limit Warnings**: Visual indicators (⚠️ at 80%, 🔴 at 100%) when approaching or exceeding model context limits
- **Project-wide Token Count**: New status bar option for entire workspace token counting with smart caching
- **Multi-file Tree View**: Interactive summary with hierarchical folder structure, clickable files, and folder token totals
- **Folder Token Totals**: Each folder in the tree view now displays its total token count

### Changed
- **Codebase Refactoring**: Reorganized into modular architecture for better maintainability
- **Model Accuracy**: Updated model registry with verified 2026 specifications, including precise context limits (e.g., Grok 4 at 2M, Gemini 3 at ~1M) and corrected token factors

### Fixed
- **Empty Files**: Empty files now correctly show as 0 tokens instead of being marked as binary

## [1.0.2] - 2026-02-01

### Added
- **Selection Token Count**: When text is selected in the editor, "Count Tokens" now counts only the selection instead of the entire file.

### Fixed
- **Folder Counting**: Binary files (images, PDFs, executables) are now correctly skipped when counting tokens in folders.

## [1.0.1] - 2026-02-01

### Fixed
- **Marketplace Icon**: Fixed icon not displaying in VS Code Marketplace and Open VSX by using absolute GitHub URL.

### Changed
- **Compatibility**: Lowered minimum VS Code version to 1.85.0 for broader IDE support (Cursor, VSCodium, etc.).

## [1.0.0] - 2026-02-01

### Added
- **Initial Release**: Launched LLM Tokenizer for VS Code! 🎉
- **Multi-Model Support**: Added support for 37+ AI models including:
    - OpenAI: GPT-5.2, GPT-4o, o1, o3-mini.
    - Anthropic: Claude Sonnet 4.5, Opus 4.5.
    - Google: Gemini 3 Flash/Pro.
    - DeepSeek V3, Llama 3, Grok, and more.
- **Folder Analysis**: Recursive token counting for entire directories via context menu.
- **Status Bar Integration**: Real-time token counter for the active file.
- **Binary File Detection**: Graceful handling of unsupported file types (images, PDFs, etc.).
- **Smart Caching**: Persistent model selection across sessions.
