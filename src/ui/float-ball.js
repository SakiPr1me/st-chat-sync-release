// 蓝色能量玻璃悬浮球（Canvas 2D）+ 快捷浮窗 + 拓展菜单入口模块

// 0.12.83 悬浮球图标内联 SVG(fa 原样式, 不依赖 FontAwesome 字体——旧浏览器/字体加载失败也可见)
export const CS_FA_ICONS = {
    'gear': { v:'0 0 512 512', d:'M495.9 166.6c3.2 8.7 .5 18.4-6.4 24.6l-43.3 39.4c1.1 8.3 1.7 16.8 1.7 25.4s-.6 17.1-1.7 25.4l43.3 39.4c6.9 6.2 9.6 15.9 6.4 24.6c-4.4 11.9-9.7 23.3-15.8 34.3l-4.7 8.1c-6.6 11-14 21.4-22.1 31.2c-5.9 7.2-15.7 9.6-24.5 6.8l-55.7-17.7c-13.4 10.3-28.2 18.9-44 25.4l-12.5 57.1c-2 9.1-9 16.3-18.2 17.8c-13.8 2.3-28 3.5-42.5 3.5s-28.7-1.2-42.5-3.5c-9.2-1.5-16.2-8.7-18.2-17.8l-12.5-57.1c-15.8-6.5-30.6-15.1-44-25.4L83.1 425.9c-8.8 2.8-18.6 .3-24.5-6.8c-8.1-9.8-15.5-20.2-22.1-31.2l-4.7-8.1c-6.1-11-11.4-22.4-15.8-34.3c-3.2-8.7-.5-18.4 6.4-24.6l43.3-39.4C64.6 273.1 64 264.6 64 256s.6-17.1 1.7-25.4L22.4 191.2c-6.9-6.2-9.6-15.9-6.4-24.6c4.4-11.9 9.7-23.3 15.8-34.3l4.7-8.1c6.6-11 14-21.4 22.1-31.2c5.9-7.2 15.7-9.6 24.5-6.8l55.7 17.7c13.4-10.3 28.2-18.9 44-25.4l12.5-57.1c2-9.1 9-16.3 18.2-17.8C227.3 1.2 241.5 0 256 0s28.7 1.2 42.5 3.5c9.2 1.5 16.2 8.7 18.2 17.8l12.5 57.1c15.8 6.5 30.6 15.1 44 25.4l55.7-17.7c8.8-2.8 18.6-.3 24.5 6.8c8.1 9.8 15.5 20.2 22.1 31.2l4.7 8.1c6.1 11 11.4 22.4 15.8 34.3zM256 336a80 80 0 1 0 0-160 80 80 0 1 0 0 160z' },
    'arrows-rotate': { v:'0 0 512 512', d:'M105.1 202.6c7.7-21.8 20.2-42.3 37.8-59.8c62.5-62.5 163.8-62.5 226.3 0L386.3 160H352c-17.7 0-32 14.3-32 32s14.3 32 32 32H463.5c0 0 0 0 0 0h.4c17.7 0 32-14.3 32-32V80c0-17.7-14.3-32-32-32s-32 14.3-32 32v35.2L414.4 97.6c-87.5-87.5-229.3-87.5-316.8 0C73.2 122 55.6 150.7 44.8 181.4c-5.9 16.7 2.9 34.9 19.5 40.8s34.9-2.9 40.8-19.5zM39 289.3c-5 1.5-9.8 4.2-13.7 8.2c-4 4-6.7 8.8-8.1 14c-.3 1.2-.6 2.5-.8 3.8c-.3 1.7-.4 3.4-.4 5.1V432c0 17.7 14.3 32 32 32s32-14.3 32-32V396.9l17.6 17.5 0 0c87.5 87.4 229.3 87.4 316.7 0c24.4-24.4 42.1-53.1 52.9-83.7c5.9-16.7-2.9-34.9-19.5-40.8s-34.9 2.9-40.8 19.5c-7.7 21.8-20.2 42.3-37.8 59.8c-62.5 62.5-163.8 62.5-226.3 0l-.1-.1L125.6 352H160c17.7 0 32-14.3 32-32s-14.3-32-32-32H48.4c-1.6 0-3.2 .1-4.8 .3s-3.1 .5-4.6 1z' },
    'bolt': { v:'0 0 448 512', d:'M349.4 44.6c5.9-13.7 1.5-29.7-10.6-38.5s-28.6-8-39.9 1.8l-256 224c-10 8.8-13.6 22.9-8.9 35.3S50.7 288 64 288H175.5L98.6 467.4c-5.9 13.7-1.5 29.7 10.6 38.5s28.6 8 39.9-1.8l256-224c10-8.8 13.6-22.9 8.9-35.3s-16.6-20.7-30-20.7H272.5L349.4 44.6z' },
    'book': { v:'0 0 448 512', d:'M96 0C43 0 0 43 0 96V416c0 53 43 96 96 96H384h32c17.7 0 32-14.3 32-32s-14.3-32-32-32V384c17.7 0 32-14.3 32-32V32c0-17.7-14.3-32-32-32H384 96zm0 384H352v64H96c-17.7 0-32-14.3-32-32s14.3-32 32-32zm32-240c0-8.8 7.2-16 16-16H336c8.8 0 16 7.2 16 16s-7.2 16-16 16H144c-8.8 0-16-7.2-16-16zm16 48H336c8.8 0 16 7.2 16 16s-7.2 16-16 16H144c-8.8 0-16-7.2-16-16s7.2-16 16-16z' },
    'brain': { v:'0 0 512 512', d:'M184 0c30.9 0 56 25.1 56 56V456c0 30.9-25.1 56-56 56c-28.9 0-52.7-21.9-55.7-50.1c-5.2 1.4-10.7 2.1-16.3 2.1c-35.3 0-64-28.7-64-64c0-7.4 1.3-14.6 3.6-21.2C21.4 367.4 0 338.2 0 304c0-31.9 18.7-59.5 45.8-72.3C37.1 220.8 32 207 32 192c0-30.7 21.6-56.3 50.4-62.6C80.8 123.9 80 118 80 112c0-29.9 20.6-55.1 48.3-62.1C131.3 21.9 155.1 0 184 0zM328 0c28.9 0 52.6 21.9 55.7 49.9c27.8 7 48.3 32.1 48.3 62.1c0 6-.8 11.9-2.4 17.4c28.8 6.2 50.4 31.9 50.4 62.6c0 15-5.1 28.8-13.8 39.7C493.3 244.5 512 272.1 512 304c0 34.2-21.4 63.4-51.6 74.8c2.3 6.6 3.6 13.8 3.6 21.2c0 35.3-28.7 64-64 64c-5.6 0-11.1-.7-16.3-2.1c-3 28.2-26.8 50.1-55.7 50.1c-30.9 0-56-25.1-56-56V56c0-30.9 25.1-56 56-56z' },
    'broom': { v:'0 0 576 512', d:'M566.6 54.6c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0l-192 192-34.7-34.7c-4.2-4.2-10-6.6-16-6.6c-12.5 0-22.6 10.1-22.6 22.6v29.1L364.3 320h29.1c12.5 0 22.6-10.1 22.6-22.6c0-6-2.4-11.8-6.6-16l-34.7-34.7 192-192zM341.1 353.4L222.6 234.9c-42.7-3.7-85.2 11.7-115.8 42.3l-8 8C76.5 307.5 64 337.7 64 369.2c0 6.8 7.1 11.2 13.2 8.2l51.1-25.5c5-2.5 9.5 4.1 5.4 7.9L7.3 473.4C2.7 477.6 0 483.6 0 489.9C0 502.1 9.9 512 22.1 512l173.3 0c38.8 0 75.9-15.4 103.4-42.8c30.6-30.6 45.9-73.1 42.3-115.8z' },
    'cloud-arrow-down': { v:'0 0 640 512', d:'M144 480C64.5 480 0 415.5 0 336c0-62.8 40.2-116.2 96.2-135.9c-.1-2.7-.2-5.4-.2-8.1c0-88.4 71.6-160 160-160c59.3 0 111 32.2 138.7 80.2C409.9 102 428.3 96 448 96c53 0 96 43 96 96c0 12.2-2.3 23.8-6.4 34.6C596 238.4 640 290.1 640 352c0 70.7-57.3 128-128 128H144zm79-167l80 80c9.4 9.4 24.6 9.4 33.9 0l80-80c9.4-9.4 9.4-24.6 0-33.9s-24.6-9.4-33.9 0l-39 39V184c0-13.3-10.7-24-24-24s-24 10.7-24 24V318.1l-39-39c-9.4-9.4-24.6-9.4-33.9 0s-9.4 24.6 0 33.9z' },
    'cloud-arrow-up': { v:'0 0 640 512', d:'M144 480C64.5 480 0 415.5 0 336c0-62.8 40.2-116.2 96.2-135.9c-.1-2.7-.2-5.4-.2-8.1c0-88.4 71.6-160 160-160c59.3 0 111 32.2 138.7 80.2C409.9 102 428.3 96 448 96c53 0 96 43 96 96c0 12.2-2.3 23.8-6.4 34.6C596 238.4 640 290.1 640 352c0 70.7-57.3 128-128 128H144zm79-217c-9.4 9.4-9.4 24.6 0 33.9s24.6 9.4 33.9 0l39-39V392c0 13.3 10.7 24 24 24s24-10.7 24-24V257.9l39 39c9.4 9.4 24.6 9.4 33.9 0s9.4-24.6 0-33.9l-80-80c-9.4-9.4-24.6-9.4-33.9 0l-80 80z' },
    'comments': { v:'0 0 640 512', d:'M208 352c114.9 0 208-78.8 208-176S322.9 0 208 0S0 78.8 0 176c0 38.6 14.7 74.3 39.6 103.4c-3.5 9.4-8.7 17.7-14.2 24.7c-4.8 6.2-9.7 11-13.3 14.3c-1.8 1.6-3.3 2.9-4.3 3.7c-.5 .4-.9 .7-1.1 .8l-.2 .2 0 0 0 0C1 327.2-1.4 334.4 .8 340.9S9.1 352 16 352c21.8 0 43.8-5.6 62.1-12.5c9.2-3.5 17.8-7.4 25.3-11.4C134.1 343.3 169.8 352 208 352zM448 176c0 112.3-99.1 196.9-216.5 207C255.8 457.4 336.4 512 432 512c38.2 0 73.9-8.7 104.7-23.9c7.5 4 16 7.9 25.2 11.4c18.3 6.9 40.3 12.5 62.1 12.5c6.9 0 13.1-4.5 15.2-11.1c2.1-6.6-.2-13.8-5.8-17.9l0 0 0 0-.2-.2c-.2-.2-.6-.4-1.1-.8c-1-.8-2.5-2-4.3-3.7c-3.6-3.3-8.5-8.1-13.3-14.3c-5.5-7-10.7-15.4-14.2-24.7c24.9-29 39.6-64.7 39.6-103.4c0-92.8-84.9-168.9-192.6-175.5c.4 5.1 .6 10.3 .6 15.5z' },
    'database': { v:'0 0 448 512', d:'M448 80v48c0 44.2-100.3 80-224 80S0 172.2 0 128V80C0 35.8 100.3 0 224 0S448 35.8 448 80zM393.2 214.7c20.8-7.4 39.9-16.9 54.8-28.6V288c0 44.2-100.3 80-224 80S0 332.2 0 288V186.1c14.9 11.8 34 21.2 54.8 28.6C99.7 230.7 159.5 240 224 240s124.3-9.3 169.2-25.3zM0 346.1c14.9 11.8 34 21.2 54.8 28.6C99.7 390.7 159.5 400 224 400s124.3-9.3 169.2-25.3c20.8-7.4 39.9-16.9 54.8-28.6V432c0 44.2-100.3 80-224 80S0 476.2 0 432V346.1z' },
    'list-check': { v:'0 0 512 512', d:'M152.1 38.2c9.9 8.9 10.7 24 1.8 33.9l-72 80c-4.4 4.9-10.6 7.8-17.2 7.9s-12.9-2.4-17.6-7L7 113C-2.3 103.6-2.3 88.4 7 79s24.6-9.4 33.9 0l22.1 22.1 55.1-61.2c8.9-9.9 24-10.7 33.9-1.8zm0 160c9.9 8.9 10.7 24 1.8 33.9l-72 80c-4.4 4.9-10.6 7.8-17.2 7.9s-12.9-2.4-17.6-7L7 273c-9.4-9.4-9.4-24.6 0-33.9s24.6-9.4 33.9 0l22.1 22.1 55.1-61.2c8.9-9.9 24-10.7 33.9-1.8zM224 96c0-17.7 14.3-32 32-32H480c17.7 0 32 14.3 32 32s-14.3 32-32 32H256c-17.7 0-32-14.3-32-32zm0 160c0-17.7 14.3-32 32-32H480c17.7 0 32 14.3 32 32s-14.3 32-32 32H256c-17.7 0-32-14.3-32-32zM160 416c0-17.7 14.3-32 32-32H480c17.7 0 32 14.3 32 32s-14.3 32-32 32H192c-17.7 0-32-14.3-32-32zM48 368a48 48 0 1 1 0 96 48 48 0 1 1 0-96z' },
    'palette': { v:'0 0 512 512', d:'M512 256c0 .9 0 1.8 0 2.7c-.4 36.5-33.6 61.3-70.1 61.3H344c-26.5 0-48 21.5-48 48c0 3.4 .4 6.7 1 9.9c2.1 10.2 6.5 20 10.8 29.9c6.1 13.8 12.1 27.5 12.1 42c0 31.8-21.6 60.7-53.4 62c-3.5 .1-7 .2-10.6 .2C114.6 512 0 397.4 0 256S114.6 0 256 0S512 114.6 512 256zM128 288a32 32 0 1 0 -64 0 32 32 0 1 0 64 0zm0-96a32 32 0 1 0 0-64 32 32 0 1 0 0 64zM288 96a32 32 0 1 0 -64 0 32 32 0 1 0 64 0zm96 96a32 32 0 1 0 0-64 32 32 0 1 0 0 64z' },
    'plug': { v:'0 0 384 512', d:'M96 0C78.3 0 64 14.3 64 32v96h64V32c0-17.7-14.3-32-32-32zM288 0c-17.7 0-32 14.3-32 32v96h64V32c0-17.7-14.3-32-32-32zM32 160c-17.7 0-32 14.3-32 32s14.3 32 32 32v32c0 77.4 55 142 128 156.8V480c0 17.7 14.3 32 32 32s32-14.3 32-32V412.8C297 398 352 333.4 352 256V224c17.7 0 32-14.3 32-32s-14.3-32-32-32H32z' },
    'route': { v:'0 0 512 512', d:'M512 96c0 50.2-59.1 125.1-84.6 155c-3.8 4.4-9.4 6.1-14.5 5H320c-17.7 0-32 14.3-32 32s14.3 32 32 32h96c53 0 96 43 96 96s-43 96-96 96H139.6c8.7-9.9 19.3-22.6 30-36.8c6.3-8.4 12.8-17.6 19-27.2H416c17.7 0 32-14.3 32-32s-14.3-32-32-32H320c-53 0-96-43-96-96s43-96 96-96h39.8c-21-31.5-39.8-67.7-39.8-96c0-53 43-96 96-96s96 43 96 96zM117.1 489.1c-3.8 4.3-7.2 8.1-10.1 11.3l-1.8 2-.2-.2c-6 4.6-14.6 4-20-1.8C59.8 473 0 402.5 0 352c0-53 43-96 96-96s96 43 96 96c0 30-21.1 67-43.5 97.9c-10.7 14.7-21.7 28-30.8 38.5l-.6 .7zM128 352a32 32 0 1 0 -64 0 32 32 0 1 0 64 0zM416 128a32 32 0 1 0 0-64 32 32 0 1 0 0 64z' },
    'scissors': { v:'0 0 512 512', d:'M256 192l-39.5-39.5c4.9-12.6 7.5-26.2 7.5-40.5C224 50.1 173.9 0 112 0S0 50.1 0 112s50.1 112 112 112c14.3 0 27.9-2.7 40.5-7.5L192 256l-39.5 39.5c-12.6-4.9-26.2-7.5-40.5-7.5C50.1 288 0 338.1 0 400s50.1 112 112 112s112-50.1 112-112c0-14.3-2.7-27.9-7.5-40.5L499.2 76.8c7.1-7.1 7.1-18.5 0-25.6c-28.3-28.3-74.1-28.3-102.4 0L256 192zm22.6 150.6L396.8 460.8c28.3 28.3 74.1 28.3 102.4 0c7.1-7.1 7.1-18.5 0-25.6L342.6 278.6l-64 64zM64 112a48 48 0 1 1 96 0 48 48 0 1 1 -96 0zm48 240a48 48 0 1 1 0 96 48 48 0 1 1 0-96z' },
    'screwdriver-wrench': { v:'0 0 512 512', d:'M78.6 5C69.1-2.4 55.6-1.5 47 7L7 47c-8.5 8.5-9.4 22-2.1 31.6l80 104c4.5 5.9 11.6 9.4 19 9.4h54.1l109 109c-14.7 29-10 65.4 14.3 89.6l112 112c12.5 12.5 32.8 12.5 45.3 0l64-64c12.5-12.5 12.5-32.8 0-45.3l-112-112c-24.2-24.2-60.6-29-89.6-14.3l-109-109V104c0-7.5-3.5-14.5-9.4-19L78.6 5zM19.9 396.1C7.2 408.8 0 426.1 0 444.1C0 481.6 30.4 512 67.9 512c18 0 35.3-7.2 48-19.9L233.7 374.3c-7.8-20.9-9-43.6-3.6-65.1l-61.7-61.7L19.9 396.1zM512 144c0-10.5-1.1-20.7-3.2-30.5c-2.4-11.2-16.1-14.1-24.2-6l-63.9 63.9c-3 3-7.1 4.7-11.3 4.7H352c-8.8 0-16-7.2-16-16V102.6c0-4.2 1.7-8.3 4.7-11.3l63.9-63.9c8.1-8.1 5.2-21.8-6-24.2C388.7 1.1 378.5 0 368 0C288.5 0 224 64.5 224 144l0 .8 85.3 85.3c36-9.1 75.8 .5 104 28.7L429 274.5c49-23 83-72.8 83-130.5zM56 432a24 24 0 1 1 48 0 24 24 0 1 1 -48 0z' },
    'tag': { v:'0 0 448 512', d:'M0 80V229.5c0 17 6.7 33.3 18.7 45.3l176 176c25 25 65.5 25 90.5 0L418.7 317.3c25-25 25-65.5 0-90.5l-176-176c-12-12-28.3-18.7-45.3-18.7H48C21.5 32 0 53.5 0 80zm112 32a32 32 0 1 1 0 64 32 32 0 1 1 0-64z' },
    'user': { v:'0 0 448 512', d:'M224 256A128 128 0 1 0 224 0a128 128 0 1 0 0 256zm-45.7 48C79.8 304 0 383.8 0 482.3C0 498.7 13.3 512 29.7 512H418.3c16.4 0 29.7-13.3 29.7-29.7C448 383.8 368.2 304 269.7 304H178.3z' },
    'wand-magic-sparkles': { v:'0 0 576 512', d:'M234.7 42.7L197 56.8c-3 1.1-5 4-5 7.2s2 6.1 5 7.2l37.7 14.1L248.8 123c1.1 3 4 5 7.2 5s6.1-2 7.2-5l14.1-37.7L315 71.2c3-1.1 5-4 5-7.2s-2-6.1-5-7.2L277.3 42.7 263.2 5c-1.1-3-4-5-7.2-5s-6.1 2-7.2 5L234.7 42.7zM46.1 395.4c-18.7 18.7-18.7 49.1 0 67.9l34.6 34.6c18.7 18.7 49.1 18.7 67.9 0L529.9 116.5c18.7-18.7 18.7-49.1 0-67.9L495.3 14.1c-18.7-18.7-49.1-18.7-67.9 0L46.1 395.4zM484.6 82.6l-105 105-23.3-23.3 105-105 23.3 23.3zM7.5 117.2C3 118.9 0 123.2 0 128s3 9.1 7.5 10.8L64 160l21.2 56.5c1.7 4.5 6 7.5 10.8 7.5s9.1-3 10.8-7.5L128 160l56.5-21.2c4.5-1.7 7.5-6 7.5-10.8s-3-9.1-7.5-10.8L128 96 106.8 39.5C105.1 35 100.8 32 96 32s-9.1 3-10.8 7.5L64 96 7.5 117.2zm352 256c-4.5 1.7-7.5 6-7.5 10.8s3 9.1 7.5 10.8L416 416l21.2 56.5c1.7 4.5 6 7.5 10.8 7.5s9.1-3 10.8-7.5L480 416l56.5-21.2c4.5-1.7 7.5-6 7.5-10.8s-3-9.1-7.5-10.8L480 352l-21.2-56.5c-1.7-4.5-6-7.5-10.8-7.5s-9.1 3-10.8 7.5L416 352l-56.5 21.2z' },
    'wrench': { v:'0 0 512 512', d:'M352 320c88.4 0 160-71.6 160-160c0-15.3-2.2-30.1-6.2-44.2c-3.1-10.8-16.4-13.2-24.3-5.3l-76.8 76.8c-3 3-7.1 4.7-11.3 4.7H336c-8.8 0-16-7.2-16-16V118.6c0-4.2 1.7-8.3 4.7-11.3l76.8-76.8c7.9-7.9 5.4-21.2-5.3-24.3C382.1 2.2 367.3 0 352 0C263.6 0 192 71.6 192 160c0 19.1 3.4 37.5 9.5 54.5L19.9 396.1C7.2 408.8 0 426.1 0 444.1C0 481.6 30.4 512 67.9 512c18 0 35.3-7.2 48-19.9L297.5 310.5c17 6.2 35.4 9.5 54.5 9.5zM80 408a24 24 0 1 1 0 48 24 24 0 1 1 0-48z' },
};
export function __csSvgIcon(ico, color) {
    const key = String(ico || '').replace(/^fa-/, '');
    const m = CS_FA_ICONS[key];
    if (!m) return '';
    return `<svg viewBox="${m.v}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="width:15px;height:15px;fill:${color || 'currentColor'};flex:none"><path d="${m.d}"/></svg>`;
}


export function createFloatBallUi(deps) {
    const {
        settings,
        saveSettingsDebounced,
        ensurePanel,
        injectSettingsCss,
        openDiagReportDialog,
    } = deps;

    // ═══ 快捷入口(0.12.7, 逻辑仿 st-kimi-reasoning-injector 悬浮条) ═══
    // 悬浮球: body 级 fixed, 每个页面都在; 点头部展开/收起; 拖拽(3px阈值+边界钳制+位置记忆); 窗口缩放钳回视口
    // 条目: 功能区(直接执行, 彩色, 最前, 分隔线) + 面板区(打开对应页面, 橙); 勾选控制见 settings.floatPages
    const CS_FLOAT_PAGES = [
        { key: 'conn', ico: 'fa-plug', label: '连接配置', kw: '连接配置' },
        { key: 'roles', ico: 'fa-comments', label: '当前聊天·角色', kw: '当前聊天 / 角色' },
        { key: 'char', ico: 'fa-user', label: '角色卡', kw: '其它聊天 / 角色' },
        { key: 'wb', ico: 'fa-book', label: '世界书', kw: '独立全局世界书' },
        { key: 'cln', ico: 'fa-broom', label: '聊天清理器', kw: '聊天记录清理器' },
        { key: 'cfg', ico: 'fa-database', label: '酒馆配置', kw: '酒馆配置' },
        { key: 'asy', ico: 'fa-gear', label: '自动同步/备份', kw: '自动同步/备份' },
    ];
    function csFloatPageEnabled(key) {
        const fp = settings.floatPages;
        if (fp && typeof fp[key] === 'boolean') return fp[key];
        return true; // 新入口默认可选(0.12.6旧 floatPageKeys 数组存档不再参与, 否则会挡掉后来新增的入口)
    }
    // 0.12.8 面板型入口改"独立浮窗"(仿余温openCardFloat): 把原卡 DOM 搬进 fixed 浮窗(绑定跟元素走, 全部交互原样可用), 改完移回原位
    // ——原"滚动到面板内卡片"在面板未开时点不出来(用户反馈"点不出页面来")
    let __csFloatWin = null, __csFloatOrigin = null;
    function __csClampFloatWin(w) {
        if (!w || !w.isConnected) return;
        const r = w.getBoundingClientRect();
        const vw = window.innerWidth, vh = window.innerHeight;
        let x = (w.style.left !== '') ? parseInt(w.style.left, 10) : NaN;
        if (w.style.right !== '' && isNaN(x)) x = vw - r.width - parseInt(w.style.right, 10);
        if (isNaN(x)) x = r.left;
        let y = (w.style.top !== '') ? parseInt(w.style.top, 10) : NaN;
        if (isNaN(y)) y = r.top;
        x = Math.min(Math.max(x, 4), Math.max(vw - r.width - 4, 4));
        y = Math.min(Math.max(y, 4), Math.max(vh - r.height - 4, 4));
        if (x !== r.left || y !== r.top) { w.style.left = x + 'px'; w.style.top = y + 'px'; w.style.right = 'auto'; }
    }
    function __csFloatJumpSection(kw) {
        const details = [...document.querySelectorAll('#chat_sync_settings details.cs-fold')].find((d) => { const sm = d.querySelector('summary'); return sm && sm.textContent.includes(kw); });
        if (!details) return;
        __csCloseFloatWin(); // 已有打开的先移回
        __csFloatOrigin = { parent: details.parentNode, next: details.nextSibling };
        const w = __csEnsureFloatWin();
        const sm0 = details.querySelector('summary');
        const title = sm0 ? String(sm0.textContent).replace(/\s+/g, ' ').trim() : kw;
        w.querySelector('#cs_float_win_title').textContent = title;
        const body = w.querySelector('#cs_float_win_body');
        body.innerHTML = '';
        body.appendChild(details);
        if (sm0) sm0.style.display = 'none'; // 浮窗头已显示标题
        details.open = true;
        w.style.display = 'block';
        setTimeout(() => __csClampFloatWin(w), 30);
    }
    function __csEnsureFloatWin() {
        if (__csFloatWin && document.body.contains(__csFloatWin)) return __csFloatWin;
        const w = document.createElement('div');
        w.id = 'cs_float_win';
        w.style.cssText = 'position:fixed;top:60px;right:14px;z-index:9600;width:min(560px,94vw);max-height:84vh;overflow-y:auto;display:none;' +
            'border:1px solid var(--SmartThemeBorderColor);border-left:3px solid var(--SmartThemeQuoteColor);border-radius:12px;' +
            'background:var(--SmartThemeBlurTintColor,rgb(23 23 23));color:var(--SmartThemeBodyColor);' +
            'box-shadow:0 8px 30px rgba(0,0,0,.55);padding:10px 12px;user-select:none';
        w.innerHTML = `
            <div class="csf-float-head" style="display:flex;align-items:center;gap:6px;cursor:grab;user-select:none">
                <span style="opacity:.6;cursor:grab">⠿</span><b style="font-size:.9em" id="cs_float_win_title">设置</b>
                <button id="cs_float_win_close" type="button" style="margin-left:auto;padding:0 8px;font-size:.85em;border:1px solid var(--SmartThemeBorderColor);border-radius:6px;background:rgba(255,255,255,0.05);color:var(--SmartThemeBodyColor,#eee);border:1px solid var(--SmartThemeBorderColor);cursor:pointer">✕</button>
            </div>
            <div id="cs_float_win_body" style="margin-top:6px"></div>`;
        document.body.appendChild(w);
        const $head = $('.csf-float-head', w);
        let dragging = false, dx, dy, startX, startY;
        $head.on('mousedown touchstart', function (e) {
            if (e.target && e.target.closest && e.target.closest('button')) return;
            dragging = false;
            const ev = e.touches ? e.touches[0] : e;
            startX = ev.clientX; startY = ev.clientY;
            const pos = $(w).position();
            dx = startX - pos.left; dy = startY - pos.top;
            e.preventDefault();
        });
        $(document).on('mousemove.csfw touchmove.csfw', function (e) {
            if (dx === undefined || !w.isConnected) return;
            const ev = e.touches ? e.touches[0] : e;
            if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) dragging = true;
            if (dragging) { e.preventDefault(); $(w).css({ left: (ev.clientX - dx) + 'px', top: (ev.clientY - dy) + 'px', right: 'auto' }); }
        });
        $(document).on('mouseup.csfw touchend.csfw', function () { dx = undefined; setTimeout(() => __csClampFloatWin(w), 30); });
        $(window).on('resize.csfw', function () { if (w.style.display === 'block') __csClampFloatWin(w); });
        document.getElementById('cs_float_win_close').addEventListener('click', () => __csCloseFloatWin());
        __csFloatWin = w;
        return w;
    }
    function __csCloseFloatWin() {
        const w = __csFloatWin;
        if (w && document.body.contains(w)) {
            const body = w.querySelector('#cs_float_win_body');
            const card = body ? body.firstElementChild : null;
            if (card && __csFloatOrigin && __csFloatOrigin.parent) {
                const sm = card.querySelector('summary');
                if (sm) sm.style.display = '';
                if (__csFloatOrigin.next && __csFloatOrigin.next.parentNode === __csFloatOrigin.parent) __csFloatOrigin.parent.insertBefore(card, __csFloatOrigin.next);
                else __csFloatOrigin.parent.appendChild(card);
            }
            if (body) body.innerHTML = '';
            w.style.display = 'none';
        }
        __csFloatOrigin = null;
    }
    window.__csCloseFloatWin = __csCloseFloatWin;
    function __csRunInstant(kind) { // 复用官方按钮完整进度/冲突/提示链路
        const btn = document.getElementById(kind === 'upload' ? 'cs_push_chat' : 'cs_pull_chat');
        if (btn) { btn.click(); return; }
        deps.toastrObj?.warning('请先打开一次云同步面板，再使用快捷入口。');
    }
    // ===== 悬浮球：蓝色能量玻璃球（Canvas 2D；0.12.121） =====
    // 玻璃珠质感（中性材质，深浅主题通用）：淡冷青透光球体 + 内侧极柔暗影 + 左上柔光高光 + 锐利亮点，
    // 内部蓝色粒子自下而上漂浮（云/数据上行意象）。球外全透明。rAF 自停，后台自动暂停。
    function __csStartBubbleBall(cv) {
        try {
            const ctx = cv.getContext('2d');
            if (!ctx) return null;
            const DPR = 2;
            const S = Number(cv.getAttribute('width')) || 48;
            cv.width = S * DPR; cv.height = S * DPR;
            ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
            const CX = S / 2, CY = S / 2;
            const R = S / 2 - 1;
            const parts = [];
            const rand = (a, b) => a + Math.random() * (b - a);
            let raf = 0;
            function spawn() {
                if (parts.length >= 42) return;
                parts.push({
                    x: CX + rand(-R * 0.45, R * 0.45),
                    y: CY + R * rand(-0.1, 0.6),   // 中下冒出
                    vx: rand(-0.15, 0.15),
                    vy: rand(-1.0, -0.35),
                    life: 0,
                    max: rand(30, 60),
                    r: rand(0.5, 1.5),
                    hue: rand(200, 235),           // 蓝→青
                });
            }
            function tick() {
                if (!cv.isConnected) return;
                ctx.clearRect(0, 0, S, S);
                // 1) 玻璃体（中心透，外缘一圈冷青珠光）
                const glass = ctx.createRadialGradient(CX, CY, R * 0.2, CX, CY, R);
                glass.addColorStop(0, 'rgba(210,235,255,0.02)');
                glass.addColorStop(0.78, 'rgba(210,235,255,0.03)');
                glass.addColorStop(0.94, 'rgba(220,240,255,0.06)');
                glass.addColorStop(1, 'rgba(235,245,255,0.11)');
                ctx.fillStyle = glass;
                ctx.beginPath(); ctx.arc(CX, CY, R, 0, 6.2832); ctx.fill();
                // 2) 内部蓝色粒子（裁在球内，如气泡/流光上浮）
                ctx.save();
                ctx.beginPath(); ctx.arc(CX, CY, R - 0.5, 0, 6.2832); ctx.clip();
                const glow = ctx.createRadialGradient(CX, CY + R * 0.5, 1, CX, CY + R * 0.2, R * 1.0);
                glow.addColorStop(0, 'rgba(90,170,255,0.10)');
                glow.addColorStop(1, 'rgba(60,130,255,0)');
                ctx.fillStyle = glow;
                ctx.fillRect(0, 0, S, S);
                ctx.globalCompositeOperation = 'lighter';
                for (let i = parts.length - 1; i >= 0; i--) {
                    const p = parts[i];
                    p.life++;
                    if (p.life >= p.max) { parts.splice(i, 1); continue; }
                    p.x += p.vx + Math.sin(p.life * 0.12 + p.x * 0.15) * 0.05;
                    p.y += p.vy;
                    const k = p.life / p.max;
                    const alpha = Math.sin(Math.PI * Math.min(k * 1.5, 1)) * 0.85;
                    const light = Math.min(75 - k * 40, 72); // 蓝粒子别太亮
                    ctx.fillStyle = 'hsla(' + p.hue + ',90%,' + Math.max(light, 20) + '%,' + alpha + ')';
                    ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(p.r * (1 - k * 0.4), 0.3), 0, 6.2832); ctx.fill();
                    if (k < 0.35 && p.r > 0.9) { // 浅亮核
                        ctx.fillStyle = 'hsla(205,100%,88%,' + alpha * 0.55 + ')';
                        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.45, 0, 6.2832); ctx.fill();
                    }
                }
                ctx.restore();
                // 3) 玻璃装饰（玻璃珠质感：无线条，柔光/阴影/高光表现体积）
                ctx.save();
                ctx.beginPath(); ctx.arc(CX, CY, R, 0, 6.2832); ctx.clip();
                // 下半部柔和体积阴影（非环线，仅底部渐变）
                const sh = ctx.createRadialGradient(CX, CY + R * 0.5, R * 0.2, CX, CY + R * 0.55, R * 1.05);
                sh.addColorStop(0, 'rgba(10,16,30,0.12)');
                sh.addColorStop(0.6, 'rgba(10,16,30,0.05)');
                sh.addColorStop(1, 'rgba(10,16,30,0)');
                ctx.fillStyle = sh;
                ctx.beginPath(); ctx.arc(CX, CY, R + 1, 0, 6.2832); ctx.fill();
                const hl = ctx.createRadialGradient(CX - R * 0.36, CY - R * 0.42, 0.5, CX - R * 0.36, CY - R * 0.42, R * 0.55);
                hl.addColorStop(0, 'rgba(255,255,255,0.4)');
                hl.addColorStop(0.5, 'rgba(255,255,255,0.12)');
                hl.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.fillStyle = hl;
                ctx.beginPath();
                ctx.ellipse(CX - R * 0.36, CY - R * 0.42, R * 0.55, R * 0.4, -0.7, 0, 6.2832);
                ctx.fill();
                const hot = ctx.createRadialGradient(CX - R * 0.48, CY - R * 0.5, 0, CX - R * 0.48, CY - R * 0.5, R * 0.16);
                hot.addColorStop(0, 'rgba(255,255,255,0.88)');
                hot.addColorStop(1, 'rgba(255,255,255,0)');
                ctx.fillStyle = hot;
                ctx.beginPath(); ctx.arc(CX - R * 0.48, CY - R * 0.5, R * 0.16, 0, 6.2832); ctx.fill();
                ctx.restore();
                if (Math.random() < 0.7) spawn();
                if (Math.random() < 0.25) spawn();
                raf = requestAnimationFrame(tick);
            }
            raf = requestAnimationFrame(tick);
            return { stop() { if (raf) cancelAnimationFrame(raf); } };
        } catch (e) { return null; }
    }

    function __csUpdateFloat() {
        const id = 'cs_quick_float';
        $('#' + id).remove();
        $(document).off('.csf');
        $(window).off('.csf');
        if (settings.floatEnabled === false) return;
        const showU = settings.floatUploadChat !== false, showI = settings.floatImportChat !== false;
        const pagesOn = CS_FLOAT_PAGES.some((p) => csFloatPageEnabled(p.key)); // 0.12.7修: 只关两即时功能但页面入口还勾着时, 球不能整个消失
        if (!showU && !showI && !pagesOn) return;
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem('cs_float_pos') || 'null'); } catch (e) { }
        let dockSt = null;
        try { dockSt = JSON.parse(localStorage.getItem('cs_float_dock') || 'null'); } catch (e) { }
        const W = 40, HEAD = 40, ITEM = 38;   // 0.12.122 尺寸与余温对齐(球改小 48→40)
        const DOCK_VIS = 16;                 // 吸附时露出的可视宽度（小把手，藏大半）
        const DOCK_EDGE = Math.round(W * 1.6); // 距边缘多少 px 内松手即吸附
        // 0.12.123 边缘吸附（同余温手机悬浮球）：默认右缘靠上吸住露把手；拖到边缘吸住；点开拉出再展开，收起若贴边回吸
        let dockSide = (dockSt && (dockSt.side === 'left' || dockSt.side === 'right')) ? dockSt.side : null;
        let initPos = null;
        const maxX = window.innerWidth - W - 2, maxY = window.innerHeight - HEAD - 2;
        const clampY = (y) => Math.min(Math.max(Number(y) || 2, 2), Math.max(maxY, 2));
        if (dockSide) {
            const dockY = (dockSt && Number.isFinite(Number(dockSt.y))) ? Number(dockSt.y) : Math.max(2, Math.round(window.innerHeight * 0.16));
            initPos = { x: dockSide === 'right' ? window.innerWidth - DOCK_VIS : -(W - DOCK_VIS), y: clampY(dockY) };
        } else if (saved && Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
            initPos = { x: Math.min(Math.max(Number(saved.x), 2), Math.max(maxX, 2)), y: clampY(saved.y) };
        } else {
            // 新装默认：贴右靠上吸附
            dockSide = 'right';
            initPos = { x: window.innerWidth - DOCK_VIS, y: Math.max(2, Math.round(window.innerHeight * 0.16)) };
        }
        const $box = $(`<div id="${id}" style="
            position:fixed;z-index:9600;width:${W}px;overflow:hidden;
            border:1px solid transparent;border-radius:50%;
            background:transparent;
            box-shadow:none;user-select:none;transition:background .2s ease,border-color .2s ease,box-shadow .2s ease,border-radius .2s ease,backdrop-filter .2s ease,-webkit-backdrop-filter .2s ease;
            left:${initPos.x}px;top:${initPos.y}px;right:auto;bottom:auto;
        "></div>`).appendTo('body');
        // 0.12.81 创建后实测校验: fixed 相对布局视口, 若浏览器布局视口比可视视口大(手机/缩放), 球仍可能不在屏幕内 → 用 rect 实测拉回可视区
        try {
            const rect = $box[0].getBoundingClientRect();
            const vw = window.innerWidth, vh = window.innerHeight;
            if (!rect || rect.left < 0 || rect.top < 0 || rect.left > vw - 20 || rect.top > vh - 20 || rect.left + W > vw || rect.top + HEAD > vh) {
                const nx = Math.max(2, Math.min((rect && rect.left) || 0, vw - W - 2));
                const ny = Math.max(2, Math.min((rect && rect.top) || 0, vh - HEAD - 2));
                $box.css({ left: nx + 'px', top: ny + 'px', right: 'auto', bottom: 'auto' });
            }
        } catch (e) { }
        $box.append(`<div class="csf-head" style="position:relative;height:${HEAD}px;display:flex;align-items:center;justify-content:center;gap:2px;cursor:grab;font-size:15px;color:var(--SmartThemeBodyColor,#eee)">
            <canvas class="csf-bubble" width="40" height="40" style="position:absolute;left:0;top:0;width:40px;height:40px;pointer-events:none;display:block"></canvas>
            <span class="csf-globe" style="display:inline-flex;align-items:center;justify-content:center;cursor:pointer;filter:drop-shadow(0 1px 3px rgba(0,0,0,.35))"><svg viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="width:24px;height:24px;display:block;flex:none"><path fill="#3B88C3" d="M18 0C8.059 0 0 8.059 0 18s8.059 18 18 18 18-8.059 18-18S27.941 0 18 0zM2.05 19h3.983c.092 2.506.522 4.871 1.229 7H4.158c-1.207-2.083-1.95-4.459-2.108-7zM19 8V2.081c2.747.436 5.162 2.655 6.799 5.919H19zm7.651 2c.754 2.083 1.219 4.46 1.317 7H19v-7h7.651zM17 2.081V8h-6.799C11.837 4.736 14.253 2.517 17 2.081zM17 10v7H8.032c.098-2.54.563-4.917 1.317-7H17zM6.034 17H2.05c.158-2.54.901-4.917 2.107-7h3.104c-.705 2.129-1.135 4.495-1.227 7zm1.998 2H17v7H9.349c-.754-2.083-1.219-4.459-1.317-7zM17 28v5.919c-2.747-.437-5.163-2.655-6.799-5.919H17zm2 5.919V28h6.8c-1.637 3.264-4.053 5.482-6.8 5.919zM19 26v-7h8.969c-.099 2.541-.563 4.917-1.317 7H19zm10.967-7h3.982c-.157 2.541-.9 4.917-2.107 7h-3.104c.706-2.129 1.136-4.494 1.229-7zm0-2c-.093-2.505-.523-4.871-1.229-7h3.104c1.207 2.083 1.95 4.46 2.107 7h-3.982zm.512-9h-2.503c-.717-1.604-1.606-3.015-2.619-4.199C27.346 4.833 29.089 6.267 30.479 8zM10.643 3.801C9.629 4.985 8.74 6.396 8.023 8H5.521c1.39-1.733 3.133-3.166 5.122-4.199zM5.521 28h2.503c.716 1.604 1.605 3.015 2.619 4.198C8.654 31.166 6.911 29.733 5.521 28zm19.836 4.198c1.014-1.184 1.902-2.594 2.619-4.198h2.503c-1.39 1.733-3.133 3.166-5.122 4.198z"/></svg></span>
        </div>`);
        const $bubCv = $box.find('.csf-bubble')[0];
        if (__csStartBubbleBall($bubCv)) $box.find('.csf-globe').hide(); // canvas 可用则隐藏地球 fallback
        // 功能区(直接执行, 彩色, 在最前) + 面板区(打开对应同步页面, 橙) —— 中间分隔线
        const ACTION_DEFS = [
            { key: 'upload', ico: 'fa-cloud-arrow-up', label: '上传当前聊天', color: '#6fce6f', run: () => __csRunInstant('upload') },
            { key: 'import', ico: 'fa-cloud-arrow-down', label: '导入至当前聊天', color: '#6fbcf6', run: () => __csRunInstant('import') },
        ].filter(a => ((a.key === 'upload' && showU) || (a.key === 'import' && showI)));
        const PAGE_DEFS = CS_FLOAT_PAGES.filter((d) => csFloatPageEnabled(d.key));
        const rowCount = ACTION_DEFS.length + PAGE_DEFS.length + (ACTION_DEFS.length ? 1 : 0);
        const $items = $(`<div class="csf-body" style="overflow:hidden;height:0;background:transparent"></div>`).appendTo($box);
        ACTION_DEFS.forEach(def => {
            $items.append(`<div class="csf-item csf-action" data-act="${def.key}" style="
                height:${ITEM}px;display:flex;align-items:center;justify-content:center;font-size:16px;line-height:1;
                cursor:pointer;border-bottom:1px solid rgba(128,128,128,.28);position:relative
            " title="${def.label}"><span style="display:inline-flex;align-items:center;justify-content:center">${__csSvgIcon(def.ico, def.color)}</span></div>`);
        });
        if (ACTION_DEFS.length) $items.append(`<div class="csf-sep" style="height:5px;background:rgba(128,128,128,0.12);border-bottom:1px solid rgba(128,128,128,.25);cursor:default"></div>`);
        PAGE_DEFS.forEach(def => {
            $items.append(`<div class="csf-item" data-act="${def.key}" style="
                height:${ITEM}px;display:flex;align-items:center;justify-content:center;font-size:16px;line-height:1;
                cursor:pointer;border-bottom:1px solid rgba(128,128,128,.28);position:relative
            " title="打开「${def.label}」页面"><span style="display:inline-flex;align-items:center;justify-content:center">${__csSvgIcon(def.ico, 'var(--SmartThemeQuoteColor)')}</span></div>`);
        });
        $items.find('.csf-item').on('mouseenter', function () { $(this).css('background', 'rgba(128,128,128,.22)'); });
        $items.find('.csf-item').on('mouseleave', function () { $(this).css('background', ''); });
        let expanded = false;
        function setExpanded(on) {
            expanded = on;
            const h = on ? rowCount * ITEM : 0;
            $items.css({ height: h + 'px', opacity: on ? 1 : 0, transition: 'height .22s ease, opacity .18s ease' });
            // 0.12.125 展开卡不强制毛玻璃：仅当主题本身是毛玻璃风格（SmartThemeBlurTintColor 变量
            // 存在且非 transparent）才用该色做玻璃底 + blur；普通/浅色主题回退高不透明度实底保证清晰。
            const themeInfo = (() => {
                try {
                    const st = getComputedStyle(document.documentElement);
                    const blurVar = st.getPropertyValue('--SmartThemeBlurTintColor').trim();
                    const isGlass = !!blurVar && blurVar !== 'transparent' && blurVar !== 'initial' && blurVar !== 'none';
                    const v = (isGlass ? blurVar : '') || getComputedStyle(document.body).backgroundColor;
                    const m = v.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
                    const lum = m ? (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 : (isGlass ? 40 : 255);
                    return { isGlass, lum, blurVar };
                } catch (e) { return { isGlass: false, lum: 40, blurVar: '' }; }
            })();
            const solidBg = themeInfo.lum > 150
                ? 'rgba(252,252,254,0.97)'   // 浅色主题 → 近白实底
                : 'rgba(24,26,30,0.97)';      // 深色主题 → 近黑实底
            const glassBg = themeInfo.isGlass ? themeInfo.blurVar : solidBg;
            const useBlur = themeInfo.isGlass ? 'blur(20px) saturate(1.4)' : 'none';
            const cardShadow = themeInfo.lum > 150
                ? '0 0 0 1px rgba(0,0,0,0.06), 0 10px 26px rgba(0,0,0,0.12)'
                : '0 0 0 1px rgba(255,255,255,0.07), 0 12px 30px rgba(0,0,0,0.38)';
            $box.css(on ? {
                'background': 'transparent',
                'backdrop-filter': 'none',
                '-webkit-backdrop-filter': 'none',
                'border-color': 'transparent',
                'box-shadow': cardShadow,
                'border-radius': '16px',
            } : {
                'background': 'transparent',
                'backdrop-filter': 'none',
                '-webkit-backdrop-filter': 'none',
                'border-color': 'transparent',
                'box-shadow': 'none',
                'border-radius': '50%',
            });
            $items.css({
                height: h + 'px', opacity: on ? 1 : 0,
                transition: 'height .22s ease, opacity .18s ease',
                background: on ? glassBg : 'transparent',
                'backdrop-filter': on ? useBlur : 'none',
                '-webkit-backdrop-filter': on ? useBlur : 'none',
                'border-radius': on ? '0 0 15px 15px' : '0',
            });
            // 0.12.61 展开后底部超出可视区域→向上收(手机端常见: 球贴底, 菜单全展开时尾部够不着)
            if (on) {
                const top = parseInt($box.css('top') || '', 10);
                if (Number.isFinite(top)) {
                    const bh = HEAD + h;
                    const maxTop = window.innerHeight - bh - 2;
                    if (top + bh > window.innerHeight - 2 && maxTop > 2) $box.css('top', Math.max(maxTop, 2) + 'px');
                }
            }
            // 0.12.123 边缘吸附联动：点开=先拉回屏内完整再展开；收起后贴边→吸回露把手
            if (on) {
                pullOutOfDock();
            } else {
                trySnap();
            }
        }
        // ===== 位置持久化（自由位置 cs_float_pos / 吸附状态 cs_float_dock 分开存） =====
        const savePos = (x, y) => { try { localStorage.setItem('cs_float_pos', JSON.stringify({ x, y })); } catch (e) { } };
        const saveDockState = () => {
            try {
                if (dockSide) {
                    const p = $box.position();
                    localStorage.setItem('cs_float_dock', JSON.stringify({ side: dockSide, y: p.top }));
                } else {
                    localStorage.removeItem('cs_float_dock');
                }
            } catch (e) { }
        };
        const pullOutOfDock = () => {
            if (!dockSide) return;
            const side = dockSide;
            dockSide = null;
            const vw = window.innerWidth;
            const fullX = side === 'right' ? vw - W - 4 : 4;
            $box.css({ left: fullX + 'px', right: 'auto', bottom: 'auto' });
            saveDockState();
        };
        const trySnap = () => {
            const vw = window.innerWidth;
            const lx = $box.position().left;
            let side = null;
            if (lx <= DOCK_EDGE) side = 'left';
            else if (lx + W >= vw - DOCK_EDGE) side = 'right';
            if (side) {
                dockSide = side;
                $box.css({ left: (side === 'right' ? vw - DOCK_VIS : -(W - DOCK_VIS)) + 'px', right: 'auto', bottom: 'auto' });
                saveDockState();
                return true;
            }
            dockSide = null;
            saveDockState();
            return false;
        };
        setExpanded(false);
        // 桌面悬停把手：滑出整球（不展开），移开且未展开则缩回（触屏无 hover 不受影响）
        let hoverDockTimer = null;
        $box.find('.csf-head').on('mouseenter.csf', function () {
            if (hoverDockTimer) { clearTimeout(hoverDockTimer); hoverDockTimer = null; }
            if (!dockSide || expanded) return;
            const side = dockSide;
            const vw = window.innerWidth;
            $box.css({ left: (side === 'right' ? vw - W - 4 : 4) + 'px', right: 'auto', bottom: 'auto' });
        });
        $box.find('.csf-head').on('mouseleave.csf', function () {
            if (hoverDockTimer) { clearTimeout(hoverDockTimer); }
            hoverDockTimer = setTimeout(() => {
                hoverDockTimer = null;
                if (!dockSide || expanded || dragging) return;
                const side = dockSide;
                const vw = window.innerWidth;
                $box.css({ left: (side === 'right' ? vw - DOCK_VIS : -(W - DOCK_VIS)) + 'px', right: 'auto', bottom: 'auto' });
            }, 450);
        });
        $box.find('.csf-head').on('click.csf', function () { setExpanded(!expanded); });
        $items.find('.csf-item').on('click.csf', function () {
            const act = $(this).attr('data-act');
            if ($(this).hasClass('csf-action')) {
                const def = ACTION_DEFS.find(a => a.key === act);
                if (def) { try { def.run(); } catch (e) { console.warn('[chat-sync] 快捷执行失败', e); } }
                return;
            }
            const def = PAGE_DEFS.find(a => a.key === act);
            if (def) __csFloatJumpSection(def.kw);
        });
        // 拖拽(3px 阈值 + 边界钳制 + 位置记忆); 点击头部不拖拽时=展开; 拖到边缘自动吸附
        let dragging = false, dx, dy, startX, startY;
        $box.find('.csf-head').on('mousedown.csf touchstart.csf', function (e) {
            dragging = false;
            const ev = e.touches ? e.touches[0] : e;
            startX = ev.clientX;
            startY = ev.clientY;
            const pos = $box.position();
            dx = startX - pos.left;
            dy = startY - pos.top;
            $box.css({ cursor: 'grabbing', transition: 'none' });
        });
        $(document).on('mousemove.csf touchmove.csf', function (e) {
            if (!$box[0] || dx === undefined) return;
            const ev = e.touches ? e.touches[0] : e;
            if (!dragging) {
                if (Math.abs(ev.clientX - startX) <= 3 && Math.abs(ev.clientY - startY) <= 3) return;
                dragging = true;
                if (dockSide) { // 从吸附态拖起：先拉回屏内完整再拖
                    pullOutOfDock();
                    dx = startX - $box.position().left;
                    dy = startY - $box.position().top;
                }
            }
            e.preventDefault();
            const maxX = window.innerWidth - $box.outerWidth() - 2;
            const maxY = window.innerHeight - $box.outerHeight() - 2;
            const lx = Math.min(Math.max(ev.clientX - dx, 2), Math.max(maxX, 2));
            const ly = Math.min(Math.max(ev.clientY - dy, 2), Math.max(maxY, 2));
            $box.css({ left: lx + 'px', top: ly + 'px', right: 'auto', bottom: 'auto' });
            savePos(lx, ly);
        });
        $(document).on('mouseup.csf touchend.csf', function () {
            if (!$box[0]) return;
            $box.css({ cursor: '', transition: '' });
            dx = undefined;
            if (dragging) {
                dragging = false;
                if (!expanded) trySnap(); // 真拖过且收起：松手靠边 → 吸住露把手
            }
        });
        $(window).on('resize.csf', function () {
            const $b = $('#cs_quick_float');
            if (!$b.length || $b[0].style.left === '') return;
            const vw = window.innerWidth;
            if (dockSide) {
                const p = $b.position();
                const ny = Math.min(Math.max(p.top, 2), Math.max(window.innerHeight - HEAD - 2, 2));
                $b.css({ left: (dockSide === 'right' ? vw - DOCK_VIS : -(W - DOCK_VIS)) + 'px', top: ny + 'px', right: 'auto', bottom: 'auto' });
                saveDockState();
                return;
            }
            const maxX = vw - $b.outerWidth() - 2;
            const maxY = window.innerHeight - $b.outerHeight() - 2;
            let lx = parseInt($b.css('left'), 10), ly = parseInt($b.css('top'), 10);
            if (isNaN(lx) || isNaN(ly)) return;
            const nx = Math.min(Math.max(lx, 2), Math.max(maxX, 2));
            const ny = Math.min(Math.max(ly, 2), Math.max(maxY, 2));
            if (nx !== lx) $b.css('left', nx);
            if (ny !== ly) $b.css('top', ny);
            savePos(nx, ny);
        });
    }
    window.__csUpdateFloat = __csUpdateFloat;
    // 左下角拓展菜单入口(幂等重建: 勾选变化/面板重渲染后调用)
    function __csUpdateMenuEntries() {
        $('#cs_menu_upload_ext').remove();
        $('#cs_menu_import_ext').remove();
        const $menu = $('#extensionsMenu');
        if (!$menu.length) return;
        if (settings.menuUploadChat !== false) {
            $menu.append(`<a id="cs_menu_upload_ext" class="list-group-item" href="#" title="上传当前聊天（增量冲突抉择+进度悬浮卡）"><i class="fa-solid fa-cloud-arrow-up" style="color:#6fce6f"></i> 上传当前聊天</a>`);
            $('#cs_menu_upload_ext').on('click', (e) => { e.preventDefault(); e.stopPropagation(); $('#extensionsMenu').fadeOut(200); __csRunInstant('upload'); });
        }
        if (settings.menuImportChat !== false) {
            $menu.append(`<a id="cs_menu_import_ext" class="list-group-item" href="#" title="导入至当前聊天（增量补楼）"><i class="fa-solid fa-cloud-arrow-down" style="color:#6fbcf6"></i> 导入至当前聊天</a>`);
            $('#cs_menu_import_ext').on('click', (e) => { e.preventDefault(); e.stopPropagation(); $('#extensionsMenu').fadeOut(200); __csRunInstant('import'); });
        }
    }
    window.__csUpdateMenuEntries = __csUpdateMenuEntries;


    return {
        CS_FLOAT_PAGES,
        csFloatPageEnabled,
        __csUpdateFloat,
        __csUpdateMenuEntries,
        __csCloseFloatWin,
        __csFloatJumpSection,
        __csRunInstant,
    };
}
