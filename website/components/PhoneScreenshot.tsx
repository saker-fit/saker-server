import React from 'react';
import ResponsiveImage from './ResponsiveImage';

interface PhoneScreenshotProps {
  src: string;
  alt: string;
  className?: string;
  imageClassName?: string;
}

const PhoneScreenshot: React.FC<PhoneScreenshotProps> = ({
  src,
  alt,
  className = '',
  imageClassName = '',
}) => {
  return (
    <div
      className={`relative isolate overflow-visible rounded-[2.65rem] bg-[#050505] p-[5px] shadow-[0_30px_70px_rgba(0,0,0,0.5),0_10px_22px_rgba(0,0,0,0.34)] ring-1 ring-black ${className}`}
    >
      <div
        aria-hidden="true"
        className="absolute -right-[4px] top-[16%] z-0 h-12 w-[5px] rounded-r-[7px] bg-[linear-gradient(90deg,#050505,#151515_45%,#030303)] shadow-[2px_0_4px_rgba(0,0,0,0.5)] ring-1 ring-black"
      />
      <div
        aria-hidden="true"
        className="absolute -right-[4px] top-[27%] z-0 h-16 w-[5px] rounded-r-[7px] bg-[linear-gradient(90deg,#050505,#151515_45%,#030303)] shadow-[2px_0_4px_rgba(0,0,0,0.5)] ring-1 ring-black"
      />
      <div
        aria-hidden="true"
        className="absolute -left-[3px] top-[20%] z-0 h-20 w-[4px] rounded-l-[7px] bg-[linear-gradient(90deg,#020202,#151515)] shadow-[-2px_0_4px_rgba(0,0,0,0.45)] ring-1 ring-black"
      />

      <div className="relative z-10 overflow-hidden rounded-[2.35rem] bg-[linear-gradient(145deg,#181818,#030303_42%,#101010)] p-[9px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1),inset_0_0_0_3px_rgba(255,255,255,0.03),inset_0_-16px_26px_rgba(0,0,0,0.62)]">
        <div className="overflow-hidden rounded-[1.85rem] bg-black shadow-[0_0_0_1px_rgba(255,255,255,0.08)]">
          <div className="aspect-[1080/2250]">
            <ResponsiveImage
              src={src}
              alt={alt}
              width={1080}
              height={2250}
              sizes="(max-width: 640px) 80vw, (max-width: 1024px) 40vw, 320px"
              className={`h-full w-full object-cover object-top ${imageClassName}`}
            />
          </div>
        </div>
      </div>

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-[5px] z-20 rounded-[2.35rem] shadow-[inset_2px_2px_2px_rgba(255,255,255,0.12),inset_-2px_-3px_6px_rgba(0,0,0,0.85)]"
      />
    </div>
  );
};

export default PhoneScreenshot;
