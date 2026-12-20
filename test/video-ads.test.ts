import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import { MAIN_VIDEO_SELECTOR } from '../src/page/pbyp-mirror.ts';
import {
    AD_VIDEO_ATTRIBUTE,
    hideSeparateVideoAds,
    isAdLabel,
    isAdVideoUrl,
    isSeparateAdVideo,
} from '../src/page/video-ads.ts';

class FakeStyle {
    readonly props = new Map<string, string>();
    getPropertyValue(name: string): string {
        return this.props.get(name) ?? '';
    }
    setProperty(name: string, value: string, priority?: string): void {
        this.props.set(name, value);
        assert.equal(priority, 'important');
    }
    removeProperty(name: string): void {
        this.props.delete(name);
    }
}

class FakeVideo {
    currentSrc = '';
    muted = false;
    paused = false;
    pauses = 0;
    style = new FakeStyle();
    sources: string[] = [];
    readonly attributes = new Map<string, string>();

    constructor(attributes: Record<string, string> = {}) {
        for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value);
    }
    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }
    setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
    }
    removeAttribute(name: string): void {
        this.attributes.delete(name);
    }
    querySelectorAll(selector: string) {
        assert.equal(selector, 'source');
        return this.sources.map((src) => ({ getAttribute: (name: string) => (name === 'src' ? src : null) }));
    }
    pause(): void {
        this.paused = true;
        this.pauses++;
    }
}

class FakePage {
    main = new FakeVideo();
    videos: FakeVideo[] = [this.main];
    labels: Record<string, string> = {};
    readonly logs: string[] = [];

    readonly doc = {
        querySelector: (selector: string) => (selector === MAIN_VIDEO_SELECTOR ? this.main : null),
        querySelectorAll: (selector: string) => {
            assert.equal(selector, 'video');
            return this.videos;
        },
        getElementById: (id: string) => (id in this.labels ? { textContent: this.labels[id] } : null),
    } as unknown as Document;

    constructor() {
        this.main.currentSrc = 'blob:https://www.twitch.tv/0b6a';
    }
    add(video: FakeVideo): FakeVideo {
        this.videos.push(video);
        return video;
    }
    isAd(video: FakeVideo): boolean {
        return isSeparateAdVideo(video as unknown as HTMLVideoElement, this.doc);
    }
}

const AD_URL = 'https://m.media-amazon.com/images/S/vse-vms-transcoding-artifact/ad.mp4';

describe('isAdVideoUrl', () => {
    test('accepts media-amazon.com and its subdomains only', () => {
        assert.equal(isAdVideoUrl(AD_URL), true);
        assert.equal(isAdVideoUrl('https://media-amazon.com/ad.mp4'), true);
        assert.equal(isAdVideoUrl('https://notmedia-amazon.com/ad.mp4'), false);
        assert.equal(isAdVideoUrl('https://media-amazon.com.example.org/ad.mp4'), false);
        assert.equal(isAdVideoUrl('blob:https://www.twitch.tv/0b6a'), false);
        assert.equal(isAdVideoUrl('not a url'), false);
    });
});

describe('isAdLabel', () => {
    test('accepts the labels of Twitch video ads, case and spaces ignored', () => {
        assert.equal(isAdLabel('Video Advertisement'), true);
        assert.equal(isAdLabel('  this advertisement will end in 15 seconds'), true);
        assert.equal(isAdLabel('Video player'), false);
        assert.equal(isAdLabel(null), false);
    });
});

describe('isSeparateAdVideo', () => {
    test('finds the ad host in currentSrc, the src attribute or a <source>', () => {
        const page = new FakePage();
        const a = page.add(new FakeVideo());
        a.currentSrc = AD_URL;
        const b = page.add(new FakeVideo({ src: AD_URL }));
        const c = page.add(new FakeVideo());
        c.sources = [AD_URL];
        assert.deepEqual(
            [a, b, c].map((v) => page.isAd(v)),
            [true, true, true],
        );
        assert.equal(page.isAd(page.main), false);
    });

    test('trusts an ad label only off the main player, on a source neither blob nor Twitch', () => {
        const page = new FakePage();
        const labelled = page.add(
            new FakeVideo({ 'aria-label': 'Video Advertisement', src: 'https://ads.example/x.mp4' }),
        );
        assert.equal(page.isAd(labelled), true);

        page.labels.l1 = 'This advertisement will end soon';
        const byId = page.add(new FakeVideo({ 'aria-labelledby': 'other l1', src: 'https://ads.example/x.mp4' }));
        assert.equal(page.isAd(byId), true);

        const blob = page.add(new FakeVideo({ 'aria-label': 'Video Advertisement' }));
        blob.currentSrc = 'blob:https://www.twitch.tv/1';
        const twitch = page.add(
            new FakeVideo({ 'aria-label': 'Video Advertisement', src: 'https://clips.twitchcdn.net/c.mp4' }),
        );
        const noSource = page.add(new FakeVideo({ 'aria-label': 'Video Advertisement' }));
        const unlabelled = page.add(new FakeVideo({ src: 'https://ads.example/x.mp4' }));
        assert.deepEqual(
            [blob, twitch, noSource, unlabelled].map((v) => page.isAd(v)),
            [false, false, false, false],
        );

        page.main.setAttribute('aria-label', 'Video Advertisement');
        page.main.setAttribute('src', 'https://ads.example/x.mp4');
        assert.equal(page.isAd(page.main), false);
    });
});

describe('hideSeparateVideoAds', () => {
    beforeEach(() => mock.timers.enable({ apis: ['setInterval'] }));
    afterEach(() => mock.timers.reset());

    const start = (page: FakePage) =>
        hideSeparateVideoAds(page.doc, (...args: unknown[]) => page.logs.push(args.map(String).join(' ')));

    test('hides, mutes and pauses an ad, again at every check, and leaves the live alone', () => {
        const page = new FakePage();
        start(page);
        const ad = page.add(new FakeVideo());
        ad.currentSrc = AD_URL;

        mock.timers.tick(500);
        assert.equal(ad.style.getPropertyValue('display'), 'none');
        assert.equal(ad.muted, true);
        assert.equal(ad.paused, true);
        assert.equal(ad.getAttribute(AD_VIDEO_ATTRIBUTE), 'muted');
        assert.deepEqual(page.logs, ['separate video ad hidden']);

        // Twitch shows and plays it again.
        ad.style.removeProperty('display');
        ad.muted = false;
        ad.paused = false;
        mock.timers.tick(500);
        assert.equal(ad.style.getPropertyValue('display'), 'none');
        assert.equal(ad.muted, true);
        assert.equal(ad.pauses, 2);
        assert.equal(page.logs.length, 1);

        assert.equal(page.main.style.props.size, 0);
        assert.equal(page.main.muted, false);
        assert.equal(page.main.pauses, 0);
    });

    test('gives back a video reused for something else, unmuted only if AdSwap muted it', () => {
        const page = new FakePage();
        const muted = page.add(new FakeVideo({ src: AD_URL }));
        const silent = page.add(new FakeVideo({ src: AD_URL }));
        silent.muted = true;
        start(page);
        assert.equal(silent.getAttribute(AD_VIDEO_ATTRIBUTE), 'hidden');

        for (const video of [muted, silent]) video.setAttribute('src', 'https://clips.twitchcdn.net/c.mp4');
        mock.timers.tick(500);
        for (const video of [muted, silent]) {
            assert.equal(video.getAttribute(AD_VIDEO_ATTRIBUTE), null);
            assert.equal(video.style.props.size, 0);
        }
        assert.equal(muted.muted, false);
        assert.equal(silent.muted, true);
        assert.ok(page.logs.includes('video no longer an ad: shown again'));
    });

    test('a video that throws is logged and skipped, and the other videos are still checked', () => {
        const page = new FakePage();
        const broken = page.add(new FakeVideo({ src: AD_URL }));
        broken.pause = () => {
            throw new DOMException('detached', 'InvalidStateError');
        };
        const ad = page.add(new FakeVideo({ src: AD_URL }));

        assert.doesNotThrow(() => start(page));
        assert.equal(ad.style.getPropertyValue('display'), 'none');
        assert.equal(ad.paused, true);
        assert.ok(page.logs.some((line) => line.startsWith('could not check a video:')));

        ad.paused = false;
        assert.doesNotThrow(() => mock.timers.tick(500));
        assert.equal(ad.paused, true);
    });
});
