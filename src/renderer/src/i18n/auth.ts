/** Renderer copy for the login and registration pages. */
const en = {
  auth: {
    eyebrow: 'ROOM TO BREATHE',
    title: 'Slow down,\nstart from here.',
    description: 'Let the noise fall away and ease into your own quiet corner.',
    note: 'Simple · Calm · Just right'
  },
  login: {
    title: 'Welcome back',
    subtitle: 'Sign in to pick up where you left off.',
    loading: 'Signing in…',
    email: 'Email',
    password: 'Password',
    loginBtn: 'Sign in',
    noAccount: "Don't have an account?",
    goRegister: 'Register',
    emailReq: 'Email is required',
    emailInvalid: 'Please input valid email',
    passReq: 'Password is required',
    loginSuccess: 'Login Successful!',
    loginFail: 'Incorrect email or password',
    rememberAccount: 'Remember email and password',
    rememberHint: 'Use only on a trusted device. The password is protected by system encryption.',
    rememberedPassword: 'Your password is securely remembered. No need to enter it again.',
    rememberedPlaceholder: 'Password remembered; type to replace',
    useRememberedPassword: 'Use the remembered password',
    forgetRememberedAccount: 'Forget the saved account',
    rememberUnavailable: 'Secure storage is unavailable. You can still sign in with a password.',
    rememberDamaged: 'The saved information is unavailable. Enter your password or clear it.',
    rememberSaveFail: 'Signed in, but the account could not be remembered. Please retry later.',
    rememberClearFail: 'The saved account could not be cleared. Please retry.',
    rememberCleared: 'Saved account cleared',
    rememberedLoginFail: 'The saved sign-in information cannot be used. Enter your password.'
  },
  register: {
    title: 'Create account',
    subtitle: 'A fresh start, in just a few steps.',
    loading: 'Creating…',
    nickname: 'Nickname',
    email: 'Email',
    password: 'Password',
    confirmPass: 'Confirm Password',
    signupBtn: 'Sign up',
    hasAccount: 'Already have an account?',
    goLogin: 'Login',
    nickReq: 'Please input nickname',
    nickLen: 'Nickname must be 2 to 20 characters',
    nickPlace: 'How should we call you?',
    passMin: 'Length should be at least 8',
    passMatch: "Passwords don't match!",
    regSuccess: 'Registration successful! Please login.',
    regFail: 'Registration failed, please try again later',
    emailExists: 'This email is already registered'
  }
}

const zh: typeof en = {
  auth: {
    eyebrow: '留一点空间，给自己',
    title: '轻松一点，\n从这里开始。',
    description: '让纷繁回归简单，在属于你的空间里，开启新的一天。',
    note: '简单 · 从容 · 刚刚好'
  },
  login: {
    title: '欢迎回来',
    subtitle: '登录你的账号，继续美好的一天。',
    loading: '正在登录…',
    email: '邮箱',
    password: '密码',
    loginBtn: '登 录',
    noAccount: '还没有账号？',
    goRegister: '去注册',
    emailReq: '请输入邮箱',
    emailInvalid: '请输入有效的邮箱地址',
    passReq: '请输入密码',
    loginSuccess: '登录成功！',
    loginFail: '邮箱或密码错误',
    rememberAccount: '记住邮箱和密码',
    rememberHint: '只在可信设备上使用。密码由系统加密保存，不会明文落盘。',
    rememberedPassword: '密码已安全记住，无需重新输入。',
    rememberedPlaceholder: '已记住密码，可输入新密码替换',
    useRememberedPassword: '使用已记住的密码',
    forgetRememberedAccount: '忘记已保存的账号',
    rememberUnavailable: '系统安全存储暂不可用，仍可输入密码正常登录。',
    rememberDamaged: '已记住的信息已失效，请重新输入或清除。',
    rememberSaveFail: '已登录，但未能记住账号，请稍后再试。',
    rememberClearFail: '未能清除已保存的账号，请重试。',
    rememberCleared: '已清除保存的账号',
    rememberedLoginFail: '保存的登录信息无法使用，请重新输入密码。'
  },
  register: {
    title: '创建账号',
    subtitle: '一个新的开始，只需简单几步。',
    loading: '正在创建…',
    nickname: '昵称',
    email: '邮箱',
    password: '密码',
    confirmPass: '确认密码',
    signupBtn: '注 册',
    hasAccount: '已有账号？',
    goLogin: '去登录',
    nickReq: '请输入昵称',
    nickLen: '昵称长度需在 2 到 20 个字符之间',
    nickPlace: '我们该怎么称呼您？',
    passMin: '密码长度至少为 8 位',
    passMatch: '两次输入的密码不一致！',
    regSuccess: '注册成功！请登录。',
    regFail: '注册失败，请稍后重试',
    emailExists: '该邮箱已被注册'
  }
}

export const authMessages = { en, zh }
