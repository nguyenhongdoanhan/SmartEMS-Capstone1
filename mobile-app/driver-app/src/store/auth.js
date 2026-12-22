/**
 * Store xác thực (zustand) - giữ phiên đăng nhập qua AsyncStorage để không phải login lại.
 * currentRole: 'caller' | 'driver' | null (persist theo thiết bị) - null nghĩa là
 * người dùng chưa chọn vai trò -> AppNavigator hiện M-05 Chọn vai trò (Giai đoạn 2).
 * onboarded: đã xem onboarding lần đầu chưa -> không hiện lại (logout không reset).
 *
 * Lưu ý email ẩn: backend chỉ hiểu email (OAuth2) - FE tự sinh từ SĐT qua
 * emailFromPhone(), user không bao giờ nhìn thấy khái niệm email trong app.
 */
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ENV } from '../config/env';
import { authApi, setAuthToken, setUnauthorizedHandler } from '../services';

const TOKEN_KEY = '@smartems/token';
const USER_KEY = '@smartems/user';
const ROLE_KEY = '@smartems/role';
const ONBOARDED_KEY = '@smartems/onboarded';

/**
 * Sinh email nội bộ từ SĐT để khớp backend (user chốt: người gọi không bao giờ
 * thấy khái niệm email).
 *
 * Nếu người dùng nhập sẵn một email thì dùng nguyên văn: tài xế và điều phối viên
 * do admin tạo nên có email thật (driver2@smartems.local), không theo quy ước
 * {phone}@caller.smartems.app. Thiếu nhánh này thì tài xế không thể đăng nhập
 * vào app được.
 */
/** 'caller' | 'driver' nếu tài khoản thuộc đúng một trong hai vai của app; ngược lại null. */
export const roleFromUser = (user) =>
  user && (user.role === 'caller' || user.role === 'driver') ? user.role : null;

const ROLE_NAME = { caller: 'người gọi cấp cứu', driver: 'tài xế' };
const APP_NAME = { caller: 'SmartEMS Caller', driver: 'SmartEMS Driver' };

/**
 * App khóa vai trò (caller-app / driver-app) chỉ nhận đúng loại tài khoản của nó.
 * Trả về thông báo lỗi nếu tài khoản không hợp lệ, ngược lại null. App gộp không khóa.
 */
export const roleMismatchMessage = (user) => {
  if (!ENV.APP_ROLE) return null;
  const actual = roleFromUser(user);
  if (actual === ENV.APP_ROLE) return null;
  if (actual) {
    return `Đây là tài khoản ${ROLE_NAME[actual]}. Vui lòng dùng app ${APP_NAME[actual]}.`;
  }
  return `Tài khoản này không dùng được trên app ${APP_NAME[ENV.APP_ROLE]}.`;
};

export const emailFromPhone = (identifier) =>
  String(identifier).includes('@') ? String(identifier).trim()
                                   : `${identifier}@caller.smartems.app`;

export const useAuthStore = create((set, get) => ({
  user: null,
  token: null,
  currentRole: null, // 'caller' | 'driver' | null - null -> hiện M-05
  onboarded: false, // đã xem onboarding chưa
  loading: false,
  error: null,
  ready: false, // đã khôi phục phiên xong chưa (để hiện splash thay vì nhấp nháy màn Login)

  /** Gọi 1 lần lúc khởi động app - khôi phục phiên đăng nhập cũ (nếu có). */
  init: async () => {
    try {
      const [token, user, role, onboarded] = await Promise.all([
        AsyncStorage.getItem(TOKEN_KEY),
        AsyncStorage.getItem(USER_KEY),
        AsyncStorage.getItem(ROLE_KEY),
        AsyncStorage.getItem(ONBOARDED_KEY),
      ]);
      const patch = { onboarded: onboarded === 'true' };
      const storedUser = token && user ? JSON.parse(user) : null;
      if (token && roleMismatchMessage(storedUser)) {
        // Phiên cũ thuộc vai trò khác (vd bản build trước chưa khóa vai) -> bỏ, bắt đăng nhập lại
        await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY, ROLE_KEY]);
      } else if (token) {
        setAuthToken(token);
        // Token trên máy có thể ĐÃ HẾT HẠN (backend: 60 phút). Hỏi backend một câu trước
        // khi tin nó - nếu không, app mở lên như đang đăng nhập rồi mọi thao tác đều 401
        // ("Invalid or expired token" ngay trên nút gửi SOS) và người dùng bị kẹt.
        // Chỉ 401 mới bỏ phiên; mất mạng thì GIỮ phiên (app vẫn mở được khi offline).
        let expired = false;
        try {
          await authApi.me();
        } catch (err) {
          expired = err?.status === 401;
        }
        if (expired) {
          setAuthToken(null);
          await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY, ROLE_KEY]);
        } else {
          patch.token = token;
          patch.user = storedUser;
          // Ưu tiên vai trò của tài khoản; chỉ dùng vai trò đã lưu khi tài khoản không quyết định được
          patch.currentRole = ENV.APP_ROLE || roleFromUser(patch.user) || role;
        }
      }
      set(patch);
    } catch (err) {
      // AsyncStorage lỗi (hiếm) - coi như chưa đăng nhập
    }
    set({ ready: true });
  },

  /** Đăng nhập bằng SĐT + mật khẩu (M-03). Store tự map SĐT -> email nội bộ. */
  login: async (phone, password) => {
    set({ loading: true, error: null });
    try {
      const token = await authApi.login(emailFromPhone(phone), password);
      setAuthToken(token.access_token);
      const user = await authApi.me();
      const mismatch = roleMismatchMessage(user);
      if (mismatch) {
        // App khóa vai trò: đúng mật khẩu nhưng sai loại tài khoản -> không giữ token
        setAuthToken(null);
        throw new Error(mismatch);
      }
      // Vai trò lấy từ TÀI KHOẢN (backend đã phân quyền): caller -> app người gọi,
      // driver -> app tài xế. Không dùng vai trò lưu từ lần đăng nhập trước, nếu không
      // tài khoản caller đăng nhập sau một phiên tài xế sẽ vào nhầm giao diện tài xế.
      // Tài khoản khác (admin/dispatcher) vẫn để null -> hiện M-05.
      const role = ENV.APP_ROLE || roleFromUser(user);
      const persist = [
        [TOKEN_KEY, token.access_token],
        [USER_KEY, JSON.stringify(user)],
      ];
      if (role) persist.push([ROLE_KEY, role]);
      await AsyncStorage.multiSet(persist);
      set({ token: token.access_token, user, currentRole: role, loading: false });
      return user;
    } catch (err) {
      set({ loading: false, error: err.message || 'Đăng nhập thất bại' });
      throw err;
    }
  },

  /**
   * Đăng ký 3 bước xong gọi (RegisterProfile): sinh email ẩn từ SĐT, tạo tài khoản
   * backend (UserCreate: email/full_name/password/phone) rồi TỰ ĐĂNG NHẬP luôn.
   * Thành công -> token vào store, currentRole null -> AppNavigator hiện M-05.
   */
  register: async ({ phone, fullName, password }) => {
    set({ loading: true, error: null });
    try {
      await authApi.register({
        email: emailFromPhone(phone),
        full_name: fullName,
        password,
        phone,
      });
      set({ loading: false });
      await get().login(phone, password); // auto-login
    } catch (err) {
      set({ loading: false, error: err.message || 'Đăng ký thất bại' });
      throw err;
    }
  },

  /** Đã xem onboarding -> không hiện lại cho các lần mở app sau (kể cả sau logout). */
  completeOnboarding: async () => {
    try {
      await AsyncStorage.setItem(ONBOARDED_KEY, 'true');
    } catch (err) {
      // lỗi storage không chặn flow
    }
    set({ onboarded: true });
  },

  /** Đổi vai trò hiện tại ('caller' | 'driver') - persist theo thiết bị. */
  setRole: async (role) => {
    if (ENV.APP_ROLE && role !== ENV.APP_ROLE) return; // bản khóa vai trò không đổi vai được
    try {
      await AsyncStorage.setItem(ROLE_KEY, role);
    } catch (err) {
      // lỗi storage không chặn đổi vai trò trong phiên
    }
    set({ currentRole: role });
  },

  logout: async () => {
    try {
      await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY, ROLE_KEY]);
      // Không xóa ONBOARDED_KEY - onboarding chỉ hiện đúng 1 lần trọn đời cài app
    } catch (err) {
      // bỏ qua lỗi storage khi logout
    }
    setAuthToken(null);
    set({ user: null, token: null, currentRole: null, error: null });
  },

  clearError: () => set({ error: null }),
}));

// Backend trả 401 cho request đã gắn token = phiên chết -> về màn Đăng nhập kèm lý do.
// Chỉ chạy một lần mỗi phiên: nhiều request song song cùng 401 không đăng xuất nhiều lần.
let signingOut = false;
setUnauthorizedHandler(async () => {
  if (signingOut || !useAuthStore.getState().token) return;
  signingOut = true;
  try {
    await useAuthStore.getState().logout();
    useAuthStore.setState({ error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
  } finally {
    signingOut = false;
  }
});
