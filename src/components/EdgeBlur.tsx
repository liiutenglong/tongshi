/** 只保留底部导航的渐进模糊。顶部随滚动状态独立处理。 */
export function EdgeBlur() {
  return <div className="edge-blur edge-blur-bottom" aria-hidden="true" />;
}
