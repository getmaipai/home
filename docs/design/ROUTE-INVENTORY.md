# Frontend route inventory

User-facing routes registered by the Home shell and package page JSON files. Dynamic route examples use persona roster names; package detail pages use their page IDs. Kit parts list the primary visible building blocks and are an inventory aid, not a complete component trace.

| Route path | Page component or package page | App | Kit parts it uses | Notes |
|---|---|---|---|---|
| `/` | DashboardPage | Home | Sidebar, Card, PromptBar | Signed in home |
| `/chat` | ChatPage | Chat | Thread, Composer | Chat |
| `/code` | Navigate to chat | Chat | Thread, Composer | Redirect to the one chat screen. |
| `/chat/projects` | ProjectsPage | Chat | Tabs, CardGrid | Chat projects |
| `/chat/projects/alfred` | ChatPage | Chat | Thread, Composer | Project conversation example |
| `/media` | MediaHomePage | Media | Billboard, MediaTileOverlay | Media home |
| `/media/search` | MediaSearchPage | Media | Search, CardGrid | Media search |
| `/files` | FilesPage | Library | FileGrid, Dialog | Library |
| `/people` | FamilyPage | Family | Avatar, CardGrid | Household people |
| `/people/sage` | PersonProfilePage | Family | Avatar, Tabs, Card | Person profile example |
| `/reminders` | RemindersPage | Reminders | List, Card | Reminders |
| `/trackers` | TrackersPage | Trackers | Table, Card | Household trackers |
| `/goals` | GoalsPage | Goals | Card, Button | Private goals, guided reviews and the Done today tracker |
| `/notes` | NotesPage | Notes | List, Card | Notes |
| `/apps/weather` | PackageAppPage | Weather | PackagePage, Card | Weather app |
| `/settings/profile` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings profile |
| `/settings/appearance` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings appearance |
| `/settings/chat` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings chat |
| `/setup/review` | SetupReviewPage | Setup | Card, Form | Setup review wizard |
| `/sign-in` | SignInPage | Sign-in | Form, Button | Signed out sign-in |
| `/activity` | ActivityPage | Activity | List, Card | Activity feed |
| `/status` | StatusPage | Status | StatusCard, Card | System status |
| `/repairs` | RepairsPage | Repairs | StatusCard, Card | Repairs |
| `/all-apps` | AllAppsPage | Apps | CardGrid, Card | Installed apps |
| `/notifications` | NotificationsPage | Notifications | List, Card | Notifications |
| `/search` | HeaderSearch | Search | Search, Command | Header search |
| `/storage` | StoragePage | Storage | Card, Table | Storage |
| `/updates` | UpdatesPage | Updates | StatusCard, Card | Updates |
| `/backups` | BackupsPage | Backups | Card, List | Backups |
| `/privacy` | PrivacyPage | Privacy | Card, List | Privacy |
| `/clock` | ClockPage | Clock | Card, Form | Clock |
| `/apps/books/audiobooks` | `books/audiobooks.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Audiobooks. |
| `/apps/books/books` | `books/books.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Books. |
| `/apps/books/detail` | `books/detail.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Detail. |
| `/apps/books/index` | `books/index.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Index. |
| `/apps/books/listen` | `books/listen.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Listen. |
| `/apps/books/read` | `books/read.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Read. |
| `/apps/books/series-detail` | `books/series-detail.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Series Detail. |
| `/apps/books/series` | `books/series.json` (PackageAppPage) | Books | PackagePage, Card, List | Package page: Series. |
| `/apps/audio/album` | `music/album.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Album. |
| `/apps/audio/albums` | `music/albums.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Albums. |
| `/apps/audio/artist` | `music/artist.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Artist. |
| `/apps/audio/artists` | `music/artists.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Artists. |
| `/apps/audio/create` | `music/create.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Create. |
| `/apps/audio/creations` | `music/creations.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Creations. |
| `/apps/audio/edit` | `music/edit.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Edit. |
| `/apps/audio/index` | `music/index.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Index. |
| `/apps/audio/library` | `music/library.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Library. |
| `/apps/audio/liked` | `music/liked.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Liked. |
| `/apps/audio/make-album` | `music/make-album.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Make Album. |
| `/apps/audio/make-band` | `music/make-band.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Make Band. |
| `/apps/audio/make-song` | `music/make-song.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Make Song. |
| `/apps/audio/make-style` | `music/make-style.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Make Style. |
| `/apps/audio/play` | `music/play.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Play. |
| `/apps/audio/playlist` | `music/playlist.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Playlist. |
| `/apps/audio/playlists` | `music/playlists.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Playlists. |
| `/apps/audio/radio` | `music/radio.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Radio. |
| `/apps/audio/remix` | `music/remix.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Remix. |
| `/apps/audio/search` | `music/search.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Search. |
| `/apps/audio/songs` | `music/songs.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Songs. |
| `/apps/audio/station` | `music/station.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Station. |
| `/apps/audio/stems` | `music/stems.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Stems. |
| `/apps/audio/studio` | `music/studio.json` (PackageAppPage) | Music | PackagePage, Card, List | Package page: Studio. |
| `/apps/news/channel` | `news/channel.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Channel. |
| `/apps/news/following` | `news/following.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Following. |
| `/apps/news/index` | `news/index.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Index. |
| `/apps/news/mix` | `news/mix.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Mix. |
| `/apps/news/saved` | `news/saved.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Saved. |
| `/apps/news/search` | `news/search.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Search. |
| `/apps/news/story` | `news/story.json` (PackageAppPage) | News | PackagePage, Card, List | Package page: Story. |
| `/apps/podcasts/episode` | `podcasts/episode.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Episode. |
| `/apps/podcasts/episodes` | `podcasts/episodes.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Episodes. |
| `/apps/podcasts/filters` | `podcasts/filters.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Filters. |
| `/apps/podcasts/index` | `podcasts/index.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Index. |
| `/apps/podcasts/new-show` | `podcasts/new-show.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: New Show. |
| `/apps/podcasts/play` | `podcasts/play.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Play. |
| `/apps/podcasts/queue` | `podcasts/queue.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Queue. |
| `/apps/podcasts/saved` | `podcasts/saved.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Saved. |
| `/apps/podcasts/search` | `podcasts/search.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Search. |
| `/apps/podcasts/show` | `podcasts/show.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Show. |
| `/apps/podcasts/shows` | `podcasts/shows.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Shows. |
| `/apps/podcasts/stats` | `podcasts/stats.json` (PackageAppPage) | Podcasts | PackagePage, Card, List | Package page: Stats. |
| `/apps/shows/film` | `shows/film.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Film. |
| `/apps/shows/films` | `shows/films.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Films. |
| `/apps/shows/index` | `shows/index.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Index. |
| `/apps/shows/show` | `shows/show.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Show. |
| `/apps/shows/shows` | `shows/shows.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Shows. |
| `/apps/shows/watch` | `shows/watch.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Watch. |
| `/apps/shows/watchlist` | `shows/watchlist.json` (PackageAppPage) | Shows | PackagePage, Card, List | Package page: Watchlist. |
| `/apps/video/channel` | `video/channel.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Channel. |
| `/apps/video/clips-feed` | `video/clips-feed.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Clips Feed. |
| `/apps/video/clips` | `video/clips.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Clips. |
| `/apps/video/create` | `video/create.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Create. |
| `/apps/video/history` | `video/history.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: History. |
| `/apps/video/index` | `video/index.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Index. |
| `/apps/video/library` | `video/library.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Library. |
| `/apps/video/liked` | `video/liked.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Liked. |
| `/apps/video/playlist` | `video/playlist.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Playlist. |
| `/apps/video/playlists` | `video/playlists.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Playlists. |
| `/apps/video/search` | `video/search.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Search. |
| `/apps/video/studio` | `video/studio.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Studio. |
| `/apps/video/watch-later` | `video/watch-later.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Watch Later. |
| `/apps/video/watch` | `video/watch.json` (PackageAppPage) | Video | PackagePage, Card, List | Package page: Watch. |
| `/apps/weather/index` | `weather/index.json` (PackageAppPage) | Weather | PackagePage, Card, List | Package page: Index. |
| `/settings/settings` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings area: Settings. |

| `/memory` | MemoriesRedirect | Family | Card, List, Button | Shell route. |
| `/memories` | MemoriesRedirect | Family | Card, List, Button | Shell route. |
| `/storage/trash` | TrashPage | Storage | Card, List, Button | Shell route. |
| `/settings` | SettingsEntryRedirect | Settings | Card, List, Button | Shell route. |
| `/settings/home` | LegacySettingsRedirect | Settings | Card, List, Button | Shell route. |
| `/settings/account` | LegacySettingsRedirect | Settings | Card, List, Button | Shell route. |
| `/customize` | CustomizeRedirect | Settings | Card, List, Button | Shell route. |
| `/apps/video/from-picture` | LegacyCreateRedirect | Video | Card, List, Button | Shell route: the old address redirects. |
| `/apps/video/animate` | LegacyCreateRedirect | Video | Card, List, Button | Shell route: the old address redirects. |
| `/apps/video/trim` | LegacyCreateRedirect | Video | Card, List, Button | Shell route: the old address redirects. |
| `/apps/video/new-uploads` | LegacyCreateRedirect | Video | Card, List, Button | Shell route: the old address redirects. |
| `/apps/video/channels` | LegacyCreateRedirect | Video | Card, List, Button | Shell route: the old address redirects. |
| `/apps/video/categories` | LegacyCreateRedirect | Video | Card, List, Button | Shell route: the old address redirects. |
| `/apps/image/characters` | LegacyImageCastRedirect | Image | Card, List, Button | Shell route: the old address redirects. |
| `/apps/image/places` | LegacyImageCastRedirect | Image | Card, List, Button | Shell route: the old address redirects. |
| `/apps/image/props` | LegacyImageCastRedirect | Image | Card, List, Button | Shell route: the old address redirects. |
| `/apps/image/productions` | LegacyImageCastRedirect | Image | Card, List, Button | Shell route: the old address redirects. |
| `/apps/image/character-sheet` | LegacyImageCastRedirect | Image | Card, List, Button | Shell route: the old address redirects. |
| `/apps/audio/like-this` | MusicLikeThisPage | Music | Card, List, Button | Shell route. |
| `/apps/news/discuss` | NewsDiscussPage | News | Card, List, Button | Shell route. |
| `/companions` | CompanionsPage | Companions | Card, List, Button | Shell route. |
| `/companions/create` | CompanionFlowPage | Companions | Card, List, Button | Shell route. |
| `/companions/alfred/create` | CompanionFlowPage | Companions | Card, List, Button | Shell route. |
| `/companions/alfred` | CompanionDetailPage | Companions | Card, List, Button | Shell route. |
| `/house` | HousePage | Family | Card, List, Button | Shell route. |
| `/performance` | PerformancePage | Status | Card, List, Button | Shell route. |
| `/trace/alfred` | TurnTracePage | Activity | Card, List, Button | Shell route. |
| `/commands` | CommandsPage | Settings | Card, List, Button | Shell route. |
| `/users` | UsersPage | Family | Card, List, Button | Shell route. |
| `/household` | Navigate to reminders | Reminders | Card, List, Button | Shell route. |
| `/household/coming-up` | Navigate to reminders | Reminders | Card, List, Button | Shell route. |
| `/reminders/coming-up` | Navigate to reminders | Reminders | Card, List, Button | Shell route. |
| `/dev/ui` | UiShowcasePage | Developer | Card, List, Button | Shell route. |
| `/mic-test` | MicTestPage | Setup | Card, List, Button | Shell route. |
| `/reference/alfred` | ReferencePage | References | Card, List, Button | Shell route. |
| `/wikipedia/alfred` | WikipediaPage | References | Card, List, Button | Shell route. |

| `/settings/voice` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Voice and robot. |
| `/settings/notifications` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Notifications. |
| `/settings/data` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Your data and apps. |
| `/settings/household` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Household and people. |
| `/settings/privacy` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Privacy and safety. |
| `/settings/ai` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: AI and models. |
| `/settings/media` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Pictures, videos and music. |
| `/settings/home-voice` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Voice. |
| `/settings/search` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Search and web. |
| `/settings/offline-data` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Offline data. |
| `/settings/apps` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Apps and devices. |
| `/settings/backups` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Backups, storage and updates. |
| `/settings/advanced` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Advanced. |
| `/settings/account/profile` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Your profile. |
| `/settings/account/connected-accounts` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Connected accounts. |
| `/settings/ai-media/models` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: AI and models. |
| `/settings/devices/robots` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Robots. |
| `/settings/people-safety/people` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: People. |
| `/settings/privacy-memory/memories` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Memories. |
| `/settings/system/storage` | SettingsAreaPage | Settings | SettingsShell, SettingsRenderer | Settings page: Storage and backups. |

Route manifest used by the scripted capture. `auth: none` means the signed-out screen; all other routes are captured as Sage.

```json
[
  {
    "slug": "home",
    "path": "/",
    "auth": "sage"
  },
  {
    "slug": "chat",
    "path": "/chat",
    "auth": "sage"
  },
  {
    "slug": "code",
    "path": "/code",
    "auth": "sage"
  },
  {
    "slug": "chat-projects",
    "path": "/chat/projects",
    "auth": "sage"
  },
  {
    "slug": "chat-projects-alfred",
    "path": "/chat/projects/alfred",
    "auth": "sage"
  },
  {
    "slug": "media",
    "path": "/media",
    "auth": "sage"
  },
  {
    "slug": "media-search",
    "path": "/media/search",
    "auth": "sage"
  },
  {
    "slug": "files",
    "path": "/files",
    "auth": "sage"
  },
  {
    "slug": "people",
    "path": "/people",
    "auth": "sage"
  },
  {
    "slug": "people-sage",
    "path": "/people/sage",
    "auth": "sage"
  },
  {
    "slug": "reminders",
    "path": "/reminders",
    "auth": "sage"
  },
  {
    "slug": "apps-weather",
    "path": "/apps/weather",
    "auth": "sage"
  },
  {
    "slug": "settings-profile",
    "path": "/settings/profile",
    "auth": "sage"
  },
  {
    "slug": "settings-appearance",
    "path": "/settings/appearance",
    "auth": "sage"
  },
  {
    "slug": "settings-chat",
    "path": "/settings/chat",
    "auth": "sage"
  },
  {
    "slug": "setup-review",
    "path": "/setup/review",
    "auth": "sage"
  },
  {
    "slug": "sign-in",
    "path": "/sign-in",
    "auth": "none"
  },
  {
    "slug": "made",
    "path": "/made",
    "auth": "sage"
  },
  {
    "slug": "activity",
    "path": "/activity",
    "auth": "sage"
  },
  {
    "slug": "activity-undo",
    "path": "/activity/undo",
    "auth": "sage"
  },
  {
    "slug": "status",
    "path": "/status",
    "auth": "sage"
  },
  {
    "slug": "repairs",
    "path": "/repairs",
    "auth": "sage"
  },
  {
    "slug": "all-apps",
    "path": "/all-apps",
    "auth": "sage"
  },
  {
    "slug": "notifications",
    "path": "/notifications",
    "auth": "sage"
  },
  {
    "slug": "search",
    "path": "/search",
    "auth": "sage"
  },
  {
    "slug": "storage",
    "path": "/storage",
    "auth": "sage"
  },
  {
    "slug": "updates",
    "path": "/updates",
    "auth": "sage"
  },
  {
    "slug": "backups",
    "path": "/backups",
    "auth": "sage"
  },
  {
    "slug": "privacy",
    "path": "/privacy",
    "auth": "sage"
  },
  {
    "slug": "clock",
    "path": "/clock",
    "auth": "sage"
  },
  {
    "slug": "browser",
    "path": "/browser",
    "auth": "sage"
  },
  {
    "slug": "apps-books-audiobooks",
    "path": "/apps/books/audiobooks",
    "auth": "sage"
  },
  {
    "slug": "apps-books-books",
    "path": "/apps/books/books",
    "auth": "sage"
  },
  {
    "slug": "apps-books-detail",
    "path": "/apps/books/detail",
    "auth": "sage"
  },
  {
    "slug": "apps-books-index",
    "path": "/apps/books/index",
    "auth": "sage"
  },
  {
    "slug": "apps-books-listen",
    "path": "/apps/books/listen",
    "auth": "sage"
  },
  {
    "slug": "apps-books-read",
    "path": "/apps/books/read",
    "auth": "sage"
  },
  {
    "slug": "apps-books-series-detail",
    "path": "/apps/books/series-detail",
    "auth": "sage"
  },
  {
    "slug": "apps-books-series",
    "path": "/apps/books/series",
    "auth": "sage"
  },
  {
    "slug": "apps-music-album",
    "path": "/apps/audio/album",
    "auth": "sage"
  },
  {
    "slug": "apps-music-albums",
    "path": "/apps/audio/albums",
    "auth": "sage"
  },
  {
    "slug": "apps-music-artist",
    "path": "/apps/audio/artist",
    "auth": "sage"
  },
  {
    "slug": "apps-music-artists",
    "path": "/apps/audio/artists",
    "auth": "sage"
  },
  {
    "slug": "apps-music-create",
    "path": "/apps/audio/create",
    "auth": "sage"
  },
  {
    "slug": "apps-music-creations",
    "path": "/apps/audio/creations",
    "auth": "sage"
  },
  {
    "slug": "apps-music-edit",
    "path": "/apps/audio/edit",
    "auth": "sage"
  },
  {
    "slug": "apps-music-index",
    "path": "/apps/audio/index",
    "auth": "sage"
  },
  {
    "slug": "apps-music-library",
    "path": "/apps/audio/library",
    "auth": "sage"
  },
  {
    "slug": "apps-music-liked",
    "path": "/apps/audio/liked",
    "auth": "sage"
  },
  {
    "slug": "apps-music-make-album",
    "path": "/apps/audio/make-album",
    "auth": "sage"
  },
  {
    "slug": "apps-music-make-band",
    "path": "/apps/audio/make-band",
    "auth": "sage"
  },
  {
    "slug": "apps-music-make-song",
    "path": "/apps/audio/make-song",
    "auth": "sage"
  },
  {
    "slug": "apps-music-make-style",
    "path": "/apps/audio/make-style",
    "auth": "sage"
  },
  {
    "slug": "apps-music-play",
    "path": "/apps/audio/play",
    "auth": "sage"
  },
  {
    "slug": "apps-music-playlist",
    "path": "/apps/audio/playlist",
    "auth": "sage"
  },
  {
    "slug": "apps-music-playlists",
    "path": "/apps/audio/playlists",
    "auth": "sage"
  },
  {
    "slug": "apps-music-radio",
    "path": "/apps/audio/radio",
    "auth": "sage"
  },
  {
    "slug": "apps-music-remix",
    "path": "/apps/audio/remix",
    "auth": "sage"
  },
  {
    "slug": "apps-music-search",
    "path": "/apps/audio/search",
    "auth": "sage"
  },
  {
    "slug": "apps-music-songs",
    "path": "/apps/audio/songs",
    "auth": "sage"
  },
  {
    "slug": "apps-music-station",
    "path": "/apps/audio/station",
    "auth": "sage"
  },
  {
    "slug": "apps-music-stems",
    "path": "/apps/audio/stems",
    "auth": "sage"
  },
  {
    "slug": "apps-music-studio",
    "path": "/apps/audio/studio",
    "auth": "sage"
  },
  {
    "slug": "apps-news-channel",
    "path": "/apps/news/channel",
    "auth": "sage"
  },
  {
    "slug": "apps-news-following",
    "path": "/apps/news/following",
    "auth": "sage"
  },
  {
    "slug": "apps-news-index",
    "path": "/apps/news/index",
    "auth": "sage"
  },
  {
    "slug": "apps-news-mix",
    "path": "/apps/news/mix",
    "auth": "sage"
  },
  {
    "slug": "apps-news-saved",
    "path": "/apps/news/saved",
    "auth": "sage"
  },
  {
    "slug": "apps-news-search",
    "path": "/apps/news/search",
    "auth": "sage"
  },
  {
    "slug": "apps-news-story",
    "path": "/apps/news/story",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-episode",
    "path": "/apps/podcasts/episode",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-episodes",
    "path": "/apps/podcasts/episodes",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-filters",
    "path": "/apps/podcasts/filters",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-index",
    "path": "/apps/podcasts/index",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-new-show",
    "path": "/apps/podcasts/new-show",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-play",
    "path": "/apps/podcasts/play",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-queue",
    "path": "/apps/podcasts/queue",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-saved",
    "path": "/apps/podcasts/saved",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-search",
    "path": "/apps/podcasts/search",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-show",
    "path": "/apps/podcasts/show",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-shows",
    "path": "/apps/podcasts/shows",
    "auth": "sage"
  },
  {
    "slug": "apps-podcasts-stats",
    "path": "/apps/podcasts/stats",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-film",
    "path": "/apps/shows/film",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-films",
    "path": "/apps/shows/films",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-index",
    "path": "/apps/shows/index",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-show",
    "path": "/apps/shows/show",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-shows",
    "path": "/apps/shows/shows",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-watch",
    "path": "/apps/shows/watch",
    "auth": "sage"
  },
  {
    "slug": "apps-shows-watchlist",
    "path": "/apps/shows/watchlist",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-channel",
    "path": "/apps/video/channel",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-clips-feed",
    "path": "/apps/video/clips-feed",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-clips",
    "path": "/apps/video/clips",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-create",
    "path": "/apps/video/create",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-history",
    "path": "/apps/video/history",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-index",
    "path": "/apps/video/index",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-library",
    "path": "/apps/video/library",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-liked",
    "path": "/apps/video/liked",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-playlist",
    "path": "/apps/video/playlist",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-playlists",
    "path": "/apps/video/playlists",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-search",
    "path": "/apps/video/search",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-studio",
    "path": "/apps/video/studio",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-watch-later",
    "path": "/apps/video/watch-later",
    "auth": "sage"
  },
  {
    "slug": "apps-videos-watch",
    "path": "/apps/video/watch",
    "auth": "sage"
  },
  {
    "slug": "apps-weather-index",
    "path": "/apps/weather/index",
    "auth": "sage"
  },
  {
    "slug": "settings-settings",
    "path": "/settings/settings",
    "auth": "sage"
  },
  {
    "slug": "memory",
    "path": "/memory",
    "auth": "sage"
  },
  {
    "slug": "memories",
    "path": "/memories",
    "auth": "sage"
  },
  {
    "slug": "storage-trash",
    "path": "/storage/trash",
    "auth": "sage"
  },
  {
    "slug": "settings",
    "path": "/settings",
    "auth": "sage"
  },
  {
    "slug": "settings-home",
    "path": "/settings/home",
    "auth": "sage"
  },
  {
    "slug": "settings-account",
    "path": "/settings/account",
    "auth": "sage"
  },
  {
    "slug": "customize",
    "path": "/customize",
    "auth": "sage"
  },
  {
    "slug": "apps-music-like-this",
    "path": "/apps/audio/like-this",
    "auth": "sage"
  },
  {
    "slug": "apps-news-discuss",
    "path": "/apps/news/discuss",
    "auth": "sage"
  },
  {
    "slug": "companions",
    "path": "/companions",
    "auth": "sage"
  },
  {
    "slug": "companions-create",
    "path": "/companions/create",
    "auth": "sage"
  },
  {
    "slug": "companions-alfred-create",
    "path": "/companions/alfred/create",
    "auth": "sage"
  },
  {
    "slug": "companions-alfred",
    "path": "/companions/alfred",
    "auth": "sage"
  },
  {
    "slug": "house",
    "path": "/house",
    "auth": "sage"
  },
  {
    "slug": "performance",
    "path": "/performance",
    "auth": "sage"
  },
  {
    "slug": "trace-alfred",
    "path": "/trace/alfred",
    "auth": "sage"
  },
  {
    "slug": "commands",
    "path": "/commands",
    "auth": "sage"
  },
  {
    "slug": "users",
    "path": "/users",
    "auth": "sage"
  },
  {
    "slug": "household",
    "path": "/household",
    "auth": "sage"
  },
  {
    "slug": "household-coming-up",
    "path": "/household/coming-up",
    "auth": "sage"
  },
  {
    "slug": "reminders-coming-up",
    "path": "/reminders/coming-up",
    "auth": "sage"
  },
  {
    "slug": "dev-ui",
    "path": "/dev/ui",
    "auth": "sage"
  },
  {
    "slug": "mic-test",
    "path": "/mic-test",
    "auth": "sage"
  },
  {
    "slug": "reference-alfred",
    "path": "/reference/alfred",
    "auth": "sage"
  },
  {
    "slug": "wikipedia-alfred",
    "path": "/wikipedia/alfred",
    "auth": "sage"
  },
  {
    "slug": "companions-start",
    "path": "/companions/start",
    "auth": "sage"
  },
  {
    "slug": "companions-new",
    "path": "/companions/new",
    "auth": "sage"
  },
  {
    "slug": "settings-voice",
    "path": "/settings/voice",
    "auth": "sage"
  },
  {
    "slug": "settings-notifications",
    "path": "/settings/notifications",
    "auth": "sage"
  },
  {
    "slug": "settings-data",
    "path": "/settings/data",
    "auth": "sage"
  },
  {
    "slug": "settings-household",
    "path": "/settings/household",
    "auth": "sage"
  },
  {
    "slug": "settings-privacy",
    "path": "/settings/privacy",
    "auth": "sage"
  },
  {
    "slug": "settings-ai-media-models",
    "path": "/settings/ai-media/models",
    "auth": "sage"
  },
  {
    "slug": "settings-system-storage",
    "path": "/settings/system/storage",
    "auth": "sage"
  },
  {
    "slug": "settings-account-connected-accounts",
    "path": "/settings/account/connected-accounts",
    "auth": "sage"
  },
  {
    "slug": "settings-account-profile",
    "path": "/settings/account/profile",
    "auth": "sage"
  },
  {
    "slug": "settings-devices-robots",
    "path": "/settings/devices/robots",
    "auth": "sage"
  },
  {
    "slug": "settings-people-safety-people",
    "path": "/settings/people-safety/people",
    "auth": "sage"
  },
  {
    "slug": "settings-privacy-memory-memories",
    "path": "/settings/privacy-memory/memories",
    "auth": "sage"
  },
  {
    "slug": "settings-ai",
    "path": "/settings/ai",
    "auth": "sage"
  },
  {
    "slug": "settings-media",
    "path": "/settings/media",
    "auth": "sage"
  },
  {
    "slug": "settings-home-voice",
    "path": "/settings/home-voice",
    "auth": "sage"
  },
  {
    "slug": "settings-search",
    "path": "/settings/search",
    "auth": "sage"
  },
  {
    "slug": "settings-offline-data",
    "path": "/settings/offline-data",
    "auth": "sage"
  },
  {
    "slug": "settings-apps",
    "path": "/settings/apps",
    "auth": "sage"
  },
  {
    "slug": "settings-backups",
    "path": "/settings/backups",
    "auth": "sage"
  },
  {
    "slug": "settings-advanced",
    "path": "/settings/advanced",
    "auth": "sage"
  },
  {
    "slug": "apps-video-from-picture",
    "path": "/apps/video/from-picture",
    "auth": "sage"
  },
  {
    "slug": "apps-video-animate",
    "path": "/apps/video/animate",
    "auth": "sage"
  },
  {
    "slug": "apps-video-trim",
    "path": "/apps/video/trim",
    "auth": "sage"
  },
  {
    "slug": "apps-video-new-uploads",
    "path": "/apps/video/new-uploads",
    "auth": "sage"
  },
  {
    "slug": "apps-video-channels",
    "path": "/apps/video/channels",
    "auth": "sage"
  },
  {
    "slug": "apps-video-categories",
    "path": "/apps/video/categories",
    "auth": "sage"
  },
  {
    "slug": "apps-image-characters",
    "path": "/apps/image/characters",
    "auth": "sage"
  },
  {
    "slug": "apps-image-places",
    "path": "/apps/image/places",
    "auth": "sage"
  },
  {
    "slug": "apps-image-props",
    "path": "/apps/image/props",
    "auth": "sage"
  },
  {
    "slug": "apps-image-productions",
    "path": "/apps/image/productions",
    "auth": "sage"
  },
  {
    "slug": "apps-image-character-sheet",
    "path": "/apps/image/character-sheet",
    "auth": "sage"
  },
  {
    "slug": "scheduled",
    "path": "/scheduled",
    "auth": "sage"
  },
  {
    "slug": "trackers",
    "path": "/trackers",
    "auth": "sage"
  },
  {
    "slug": "notes",
    "path": "/notes",
    "auth": "sage"
  },
  {
    "slug": "goals",
    "path": "/goals",
    "auth": "sage"
  },
  {
    "slug": "settings-account-profile",
    "path": "/settings/account/profile",
    "auth": "sage"
  },
  {
    "slug": "settings-account-connected-accounts",
    "path": "/settings/account/connected-accounts",
    "auth": "sage"
  },
  {
    "slug": "settings-ai-media-models",
    "path": "/settings/ai-media/models",
    "auth": "sage"
  },
  {
    "slug": "settings-devices-robots",
    "path": "/settings/devices/robots",
    "auth": "sage"
  },
  {
    "slug": "settings-people-safety-people",
    "path": "/settings/people-safety/people",
    "auth": "sage"
  },
  {
    "slug": "settings-privacy-memory-memories",
    "path": "/settings/privacy-memory/memories",
    "auth": "sage"
  },
  {
    "slug": "settings-system-storage",
    "path": "/settings/system/storage",
    "auth": "sage"
  }
]
```
