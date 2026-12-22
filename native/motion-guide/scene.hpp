#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <istream>
#include <stdexcept>
#include <vector>

namespace guide {
struct Vec3 {
    double x, y, z;
    Vec3 operator+(Vec3 b) const { return {x + b.x, y + b.y, z + b.z}; }
    Vec3 operator-(Vec3 b) const { return {x - b.x, y - b.y, z - b.z}; }
    Vec3 operator*(double s) const { return {x * s, y * s, z * s}; }
    Vec3 scaled(Vec3 b) const { return {x * b.x, y * b.y, z * b.z}; }
    double dot(Vec3 b) const { return x * b.x + y * b.y + z * b.z; }
    Vec3 cross(Vec3 b) const { return {y * b.z - z * b.y, z * b.x - x * b.z, x * b.y - y * b.x}; }
    Vec3 unit() const {
        double len = std::sqrt(dot(*this));
        if (len < 1e-12) throw std::runtime_error("degenerate direction");
        return *this * (1 / len);
    }
};

struct Transform {
    Vec3 position, x, y, z;
    Vec3 rotate(Vec3 v) const { return x * v.x + y * v.y + z * v.z; }
    Vec3 point(Vec3 v) const { return position + rotate(v); }
    Transform compose(const Transform& child) const {
        return {point(child.position), rotate(child.x), rotate(child.y), rotate(child.z)};
    }
};

struct Key {
    int frame;
    int interpolation;
    Vec3 origin, aim; // camera: eye, target. Object: translation, Euler angles.
    double lens;
};
using Track = std::vector<Key>;

inline Key evaluate(const Track& keys, int frame) {
    auto end = std::upper_bound(keys.begin(), keys.end(), frame,
        [](int f, const Key& k) { return f < k.frame; });
    const auto& a = *(end - 1); // every track starts at 0
    if (end == keys.end() || a.frame == frame || a.interpolation == 0) return a;
    const auto& b = *end;
    double t = double(frame - a.frame) / (b.frame - a.frame);
    if (a.interpolation == 2) t = t * t * (3 - 2 * t);
    return {frame, 0, a.origin + (b.origin - a.origin) * t,
        a.aim + (b.aim - a.aim) * t, a.lens + (b.lens - a.lens) * t};
}

inline Transform transform(const Key& k) {
    const auto& a = k.aim;
    double sx = std::sin(a.x), cx = std::cos(a.x), sy = std::sin(a.y), cy = std::cos(a.y);
    double sz = std::sin(a.z), cz = std::cos(a.z);
    // Rz * Ry * Rx, basis vectors in columns. Mesh size never scales a child's coordinates.
    return {k.origin, {cz*cy, sz*cy, -sy}, {cz*sy*sx - sz*cx, sz*sy*sx + cz*cx, cy*sx},
        {cz*sy*cx + sz*sx, sz*sy*cx - cz*sx, cy*cx}};
}

struct Object {
    int shape, parent;
    Vec3 size, color;
    Track poses;
};
struct Scene {
    int width, height, start, count;
    Track camera;
    std::vector<Object> objects;
};

// Numeric transport only, no path names, scripts, assets or external references.
class Reader {
    std::istream& stream;
    int frames = 0, remainingKeys = 8192;
    template<class T> T bounded(T min, T max) {
        T n;
        if (!(stream >> n) || !(n >= min && n <= max)) throw std::runtime_error("invalid guide value");
        return n;
    }
    Vec3 vec(double lo, double hi) { return {bounded(lo, hi), bounded(lo, hi), bounded(lo, hi)}; }
    Track track(bool camera) {
        int count = bounded(1, std::min(frames, remainingKeys));
        remainingKeys -= count;
        Track keys;
        for (int i = 0; i < count; ++i) {
            int frame = i ? bounded(keys.back().frame + 1, frames - 1) : bounded(0, 0);
            Key k{frame, bounded(0, 2), vec(-1000, 1000), vec(-1000, 1000), 0};
            if (camera) k.lens = bounded(8., 250.);
            keys.push_back(k);
        }
        return keys;
    }
public:
    explicit Reader(std::istream& input) : stream(input) {}
    Scene read() {
        bounded(1, 1);
        Scene s{};
        s.width = bounded(16, 1920);
        s.height = bounded(16, 1920);
        if ((s.width | s.height) & 1 || s.width * s.height > 1920 * 1080)
            throw std::runtime_error("invalid frame size");
        frames = bounded(1, 1800);
        s.start = bounded(0, frames - 1);
        s.count = bounded(1, frames - s.start);
        s.camera = track(true);
        int objects = bounded(1, 256);
        for (int i = 0; i < objects; ++i) {
            s.objects.push_back({bounded(0, 1), bounded(-1, i - 1), vec(0.001, 1000), vec(0, 255), track(false)});
        }
        stream >> std::ws;
        if (!stream.eof()) throw std::runtime_error("unexpected guide data");
        return s;
    }
};
} // namespace guide
