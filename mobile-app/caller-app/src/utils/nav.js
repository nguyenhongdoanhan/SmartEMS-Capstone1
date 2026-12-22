/**
 * Về màn gốc của vai trò một cách AN TOÀN.
 *
 * `navigation.popToTop()` chỉ chạy khi stack có từ 2 màn trở lên. Màn ca (Tracking, Returning...)
 * có thể là màn DUY NHẤT trong stack: mở lại app giữa ca, hoặc sau chuỗi `replace()`. Khi đó
 * React Navigation báo lỗi "The action 'POP_TO_TOP' was not handled by any navigator" và nút
 * bấm không làm gì cả - người dùng kẹt ở màn đó.
 *
 * @param navigation prop `navigation` của màn
 * @param {string} rootRoute tên màn gốc (CallerTabs / DriverTabs) để reset tới khi không pop được
 */
export function goToRoot(navigation, rootRoute) {
  const routes = navigation.getState?.()?.routes;
  if (routes && routes.length > 1) {
    navigation.popToTop();
    return;
  }
  navigation.reset({ index: 0, routes: [{ name: rootRoute }] });
}
