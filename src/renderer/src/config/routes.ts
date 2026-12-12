/**
 * Route table for the renderer. Auth pages live under the AuthLayout shell;
 * signed-in pages live under the WorkspaceLayout shell. Leaf routes are added
 * as each feature is migrated, keeping the table free of unreachable entries.
 *
 * Both workspaces reuse the same layout and share the Settings view, which selects its
 * storage and workspace sections from the `workspace` meta flag.
 */
import type { RouteRecordRaw } from 'vue-router'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/home'
  },
  {
    path: '/',
    component: () => import('../views/WorkspaceLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      {
        path: 'home',
        name: 'Home',
        component: () => import('../views/home/Home.vue')
      },
      {
        path: 'notebooks',
        name: 'Notebooks',
        component: () => import('../views/notebook/NotebookList.vue')
      },
      {
        path: 'notebooks/:notebookId/diaries',
        name: 'Diaries',
        component: () => import('../views/diary/DiaryList.vue'),
        props: true
      },
      {
        path: 'notebooks/:notebookId/diaries/new',
        name: 'DiaryNew',
        component: () => import('../views/diary/DiaryEditor.vue'),
        props: true
      },
      {
        path: 'notebooks/:notebookId/diaries/:diaryId',
        name: 'DiaryDetail',
        component: () => import('../views/diary/DiaryDetail.vue'),
        props: true
      },
      {
        path: 'notebooks/:notebookId/diaries/:diaryId/edit',
        name: 'DiaryEdit',
        component: () => import('../views/diary/DiaryEditor.vue'),
        props: true
      },
      {
        path: 'trips',
        name: 'Trips',
        component: () => import('../views/trip/TripList.vue')
      },
      {
        path: 'trips/new',
        name: 'TripNew',
        component: () => import('../views/trip/TripEditor.vue')
      },
      {
        path: 'trips/abandoned',
        name: 'TripAbandoned',
        component: () => import('../views/trip/TripAbandoned.vue')
      },
      {
        path: 'trips/:itineraryId',
        name: 'TripDetail',
        component: () => import('../views/trip/TripDetail.vue'),
        props: true
      },
      {
        path: 'trips/:itineraryId/edit',
        name: 'TripEdit',
        component: () => import('../views/trip/TripEditor.vue'),
        props: true
      },
      {
        path: 'photowall',
        name: 'PhotoWall',
        component: () => import('../views/photowall/PhotoWall.vue')
      },
      {
        path: 'photowall/view',
        name: 'PhotoWallView',
        component: () => import('../views/photowall/PhotoWallView.vue')
      },
      {
        path: 'settings',
        name: 'Settings',
        component: () => import('../views/Settings.vue')
      },
      {
        // A component-less parent only tags the workspace; the shell is reused and the
        // path-less redirect keeps `/mortis` resolving to discovery.
        path: 'mortis',
        meta: { workspace: 'mortis' },
        children: [
          { path: '', redirect: { name: 'MortisDiscover' } },
          {
            path: 'discover',
            name: 'MortisDiscover',
            component: () => import('../views/mortis/Discover.vue')
          },
          {
            path: 'library',
            name: 'MortisLibrary',
            component: () => import('../views/mortis/Library.vue')
          },
          {
            path: 'playlists',
            name: 'MortisPlaylists',
            component: () => import('../views/mortis/Playlists.vue')
          },
          {
            path: 'playlists/:playlistId',
            name: 'MortisPlaylist',
            component: () => import('../views/mortis/PlaylistDetail.vue'),
            props: true
          },
          {
            path: 'history',
            name: 'MortisHistory',
            component: () => import('../views/mortis/History.vue')
          },
          {
            path: 'settings',
            name: 'MortisSettings',
            component: () => import('../views/Settings.vue')
          }
        ]
      }
    ]
  },
  {
    path: '/',
    component: () => import('../views/AuthLayout.vue'),
    children: [
      {
        path: 'login',
        name: 'Login',
        component: () => import('../views/Login.vue'),
        meta: { guestOnly: true }
      },
      {
        path: 'register',
        name: 'Register',
        component: () => import('../views/Register.vue'),
        meta: { guestOnly: true }
      }
    ]
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/home'
  }
]

export default routes
