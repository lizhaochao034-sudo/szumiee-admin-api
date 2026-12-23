/** 仅在 HTML 明确启用原型预览时使用离线演示数据。 */
export function isLearningPrototypePreview() {
    return document.querySelector('meta[name="learning-prototype-preview"][content="true"]') !== null;
}
