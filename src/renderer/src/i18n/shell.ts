/** Renderer copy shared by the shell: language switch, navigation labels and the home page. */
const en = {
  common: {
    switchLanguage: 'Switch to Chinese'
  },
  nav: {
    home: 'Home',
    trips: 'Trips',
    photowall: 'Photo wall',
    notebooks: 'Notebooks',
    settings: 'Settings',
    collapse: 'Collapse',
    expand: 'Expand',
    logoutSuccess: 'Logged out'
  },
  close: {
    title: 'Close Mutsumi?',
    subtitle: 'Choose what happens when you close the window',
    tray: 'Minimize to tray',
    trayHint: 'Hide the window and keep running in the background',
    quit: 'Quit',
    quitTitle: 'Quit Mutsumi',
    quitHint: 'End the process and close the app',
    remember: 'Remember my choice',
    rememberHint: "Don't ask again next time",
    cancel: 'Cancel'
  },
  home: {
    eyebrow: 'YOUR SPACE',
    greeting: 'Hello, {name}',
    subtitle: 'You are signed in.',
    account: 'Signed in as',
    status: 'Status',
    active: 'Active',
    shortcuts: 'Shortcuts',
    note: 'Your account stays on this device. You will need to sign in again after logging out.'
  }
}

const zh: typeof en = {
  common: {
    switchLanguage: 'Switch to English'
  },
  nav: {
    home: '主页',
    trips: '行程',
    photowall: '照片墙',
    notebooks: '日记本',
    settings: '设置',
    collapse: '收起',
    expand: '展开',
    logoutSuccess: '已退出登录'
  },
  close: {
    title: '关闭 Mutsumi?',
    subtitle: '选择关闭窗口后的操作',
    tray: '最小化至托盘',
    trayHint: '隐藏窗口，继续在后台运行',
    quit: '退出',
    quitTitle: '退出 Mutsumi',
    quitHint: '结束运行并关闭应用',
    remember: '记住我的选择',
    rememberHint: '下次关闭窗口时不再询问',
    cancel: '取消'
  },
  home: {
    eyebrow: '你的空间',
    greeting: '你好，{name}',
    subtitle: '你已成功登录。',
    account: '当前账号',
    status: '账号状态',
    active: '正常',
    shortcuts: '快捷入口',
    note: '账号信息仅保存在本机，退出后需要重新登录。'
  }
}

export const shellMessages = { en, zh }
