import { useEffect, useState } from 'react';

export type BackdropKind = 'photo' | 'custom';

export interface BackdropSetting {
  kind: BackdropKind;
  dataUrl?: string;
  /** 保存照片下标 */
  photo?: number;
  /** 兼容旧版轮换记录，手动选择始终优先。 */
  auto?: boolean;
}

const KEY = 'tongshi.backdrop';

/**
 * 实景照片（当前 18 张）。
 *
 * light 是每张图的自然光源位置和色温，玻璃卡片的高光按它走，
 * 所以换一张图，反光方向也跟着变，而不是所有背景打同一个方向的灯。
 */
export const PHOTOS = [
  { file: 'ridge.jpg', label: '云海群山', light: { x: '78%', y: '18%', rgb: '255, 196, 150' } },
  { file: 'lagoon.jpg', label: '碧湖行舟', light: { x: '74%', y: '14%', rgb: '255, 240, 210' } },
  { file: 'woods.jpg', label: '林间透光', light: { x: '62%', y: '12%', rgb: '206, 232, 170' } },
  { file: 'snowpeak.jpg', label: '云上雪峰', light: { x: '50%', y: '18%', rgb: '226, 236, 250' } },
  { file: 'valley.jpg', label: '翠谷石林', light: { x: '18%', y: '16%', rgb: '255, 230, 180' } },
  { file: 'boardwalk.jpg', label: '林间栈道', light: { x: '52%', y: '12%', rgb: '220, 235, 190' } },
  { file: 'desert.jpg', label: '荒漠孤峰', light: { x: '82%', y: '22%', rgb: '255, 206, 150' } },
  { file: 'mist.jpg', label: '山雾层叠', light: { x: '46%', y: '26%', rgb: '190, 206, 226' } },
  { file: 'starry.jpg', label: '雪山星河', light: { x: '28%', y: '14%', rgb: '176, 168, 255' } },
  { file: 'cabin.jpg', label: '湖畔木屋', light: { x: '58%', y: '18%', rgb: '255, 226, 180' } },
  { file: 'oak.jpg', label: '原野孤树', light: { x: '20%', y: '18%', rgb: '214, 236, 196' } },
  { file: 'fogpine.jpg', label: '雾锁松林', light: { x: '44%', y: '10%', rgb: '236, 244, 250' } },
  { file: 'sunsetvalley.jpg', label: '落日谷地', light: { x: '64%', y: '20%', rgb: '255, 190, 120' } },
  { file: 'lake.jpg', label: '湖光树影', light: { x: '34%', y: '20%', rgb: '198, 220, 214' } },
  { file: 'alpine.jpg', label: '山谷远湖', light: { x: '72%', y: '16%', rgb: '255, 236, 210' } },
  { file: 'fjord.jpg', label: '峡湾倒影', light: { x: '52%', y: '20%', rgb: '210, 232, 240' } },
  { file: 'goldfield.jpg', label: '黄昏麦田', light: { x: '68%', y: '26%', rgb: '255, 190, 120' } },
  { file: 'wildflower.jpg', label: '山花漫野', light: { x: '24%', y: '12%', rgb: '255, 220, 130' } },
] as const;


export function photoUrl(index: number): string {
  const p = PHOTOS[((index % PHOTOS.length) + PHOTOS.length) % PHOTOS.length];
  return `${import.meta.env.BASE_URL}backgrounds/${p.file}`;
}

/** 设置页的小缩略图：480px WebP，避免一次加载 9MB 原图。 */
export function photoThumbUrl(index: number): string {
  const p = PHOTOS[((index % PHOTOS.length) + PHOTOS.length) % PHOTOS.length];
  return `${import.meta.env.BASE_URL}backgrounds/thumbs/${p.file.replace(/\.jpg$/i, '.webp')}`;
}

/**
 * 背景大图的两档 WebP：1600px(q72) / 960px(q68)。
 * 原 jpg 保留兜底；webp 缺失时由 Backdrop 的 onError 退回 jpg。
 */
export function photoWebpUrl(index: number, width: 1600 | 960): string {
  const p = PHOTOS[((index % PHOTOS.length) + PHOTOS.length) % PHOTOS.length];
  return `${import.meta.env.BASE_URL}backgrounds/webp/${p.file.replace(/\.jpg$/i, '')}-${width}.webp`;
}


// 团队选定 09 雪山星河。按文件名定位，调整列表顺序后不改变默认照片。
export const DEFAULT_PHOTO=PHOTOS.findIndex(p=>p.file==='starry.jpg');
export function defaultPhoto():BackdropSetting{return {kind:'photo',photo:DEFAULT_PHOTO,auto:false}}
export function loadBackdrop():BackdropSetting{
  try{
    const raw=localStorage.getItem(KEY);
    const s=raw && JSON.parse(raw);
    if(s?.kind==='custom' && typeof s.dataUrl==='string' && s.dataUrl.startsWith('data:image/'))return s;
    if(s?.kind==='photo' && s.auto===false && Number.isInteger(s.photo) && PHOTOS[s.photo])return s;
  }catch{/* 存储被限制时直接用默认图 */}
  return defaultPhoto();
}
export function saveBackdrop(s:BackdropSetting){
  try{localStorage.setItem(KEY,JSON.stringify(s));return true}catch{return false}
}

/**
 * 背景层：分三层铺。
 * 1) 480px 缩略 WebP 先铺满（十几 KB，几十秒的冷启动里也能半秒内到位），
 *    加一点模糊掩盖放大，避免一屏白；
 * 2) <picture> 按屏幕宽度挑 960 / 1600 的 WebP，原 jpg 作为不支持 WebP 时的兜底；
 * 3) 大图 onLoad 后淡入盖住缩略图，onError 时退回原 jpg。
 */
export function Backdrop({ setting }: { setting: BackdropSetting }) {
  const custom = setting.kind === 'custom' && Boolean(setting.dataUrl);
  const photo = setting.photo ?? DEFAULT_PHOTO;
  // 大图没加载完之前保持透明，露出的就是缩略图
  const [ready, setReady] = useState(false);
  // picture 里的 webp 404 不会自动退回 img.src，所以自己兜一层
  const [webpFailed, setWebpFailed] = useState(false);

  // 换图先复位，否则新图会继承上一张的 is-ready 直接以透明状态出现
  useEffect(() => {
    setReady(false);
    setWebpFailed(false);
  }, [custom, photo, setting.dataUrl]);

  const shotClass = ready ? 'backdrop-shot is-ready' : 'backdrop-shot';

  return (
    <>
      <div className={`backdrop${setting.kind === 'photo' ? ' is-photo' : ''}`} aria-hidden="true">
        {custom ? (
          <img
            className={shotClass}
            src={setting.dataUrl}
            alt=""
            decoding="async"
            fetchPriority="low"
            onLoad={() => setReady(true)}
          />
        ) : (
          <div className="backdrop-photo">
            <img className="backdrop-thumb" src={photoThumbUrl(photo)} alt="" decoding="async" fetchPriority="low" />
            {webpFailed ? (
              <img
                className={shotClass}
                src={photoUrl(photo)}
                alt=""
                decoding="async"
                fetchPriority="low"
                onLoad={() => setReady(true)}
              />
            ) : (
              <picture>
                <source media="(max-width: 640px)" type="image/webp" srcSet={photoWebpUrl(photo, 960)} />
                <source type="image/webp" srcSet={photoWebpUrl(photo, 1600)} />
                <img
                  className={shotClass}
                  src={photoUrl(photo)}
                  alt=""
                  decoding="async"
                  fetchPriority="low"
                  onLoad={() => setReady(true)}
                  onError={() => {
                    setReady(false);
                    setWebpFailed(true);
                  }}
                />
              </picture>
            )}
          </div>
        )}
      </div>
      {setting.kind === 'custom' && <div className="backdrop-scrim" aria-hidden="true" />}
    </>
  );
}
