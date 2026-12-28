ЛОКАЛЬНЫЕ ШРИФТЫ (OFFLINE / ENTERPRISE)
=======================================

По умолчанию index.html подключает Cormorant Garamond и Lora через Google Fonts
с безопасным откатом на системную антикву (Georgia / Times New Roman).

Чтобы сделать сборку на 100% автономной (для закрытых корпоративных сетей без доступа
к fonts.googleapis.com):
1. Поместите сюда файлы .woff2:
   - cormorant-garamond-400.woff2
   - cormorant-garamond-500.woff2
   - lora-400.woff2
   - lora-400-italic.woff2
2. Раскомментируйте блок @font-face в начале css/tokens.css и удалите <link> на fonts.googleapis.com из index.html.
