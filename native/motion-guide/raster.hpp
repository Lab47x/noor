#pragma once

#include "scene.hpp"
#include <array>

namespace guide {
struct Triangle { Vec3 a, b, c; };
using Mesh = std::vector<Triangle>;

inline Mesh mesh(bool sphere) {
    Mesh out;
    auto quad = [&](Vec3 a, Vec3 b, Vec3 c, Vec3 d) {
        out.push_back({a, b, c});
        out.push_back({a, c, d});
    };
    if (!sphere) {
        const Vec3 half{0.5, 0.5, 0.5};
        for (Vec3 v : {Vec3{1, 0, 0}, Vec3{0, 1, 0}, Vec3{0, 0, 1}}) {
            Vec3 a{v.z, v.x, v.y}, b{v.y, v.z, v.x};
            quad(half, half-a, half-a-b, half-b);
            quad(half-v, half-v-a, half-v-a-b, half-v-b);
        }
    } else {
        constexpr int rings = 8, segments = 12;
        auto point = [](int i, int j) {
            constexpr double pi = 3.141592653589793;
            double lat = pi * (double(i) / rings - 0.5), lon = 2 * pi * j / segments;
            double r = 0.5 * std::cos(lat);
            return Vec3{r * std::cos(lon), 0.5 * std::sin(lat), r * std::sin(lon)};
        };
        for (int i = 0; i < rings; ++i)
            for (int j = 0; j < segments; ++j)
                quad(point(i,j), point(i+1,j), point(i+1,j+1), point(i,j+1));
    }
    return out;
}

class Raster {
    const int width, height;
    const std::array<Mesh, 2> meshes{mesh(false), mesh(true)};
    const Vec3 sun = Vec3{-0.4, 1, 0.7}.unit();
    std::vector<double> depth;
    std::vector<uint8_t> rgb;
    Vec3 eye{}, right{}, up{}, forward{};
    double focal = 0;

    void pixel(int index, Vec3 color) {
        rgb[index*3] = uint8_t(color.x);
        rgb[index*3+1] = uint8_t(color.y);
        rgb[index*3+2] = uint8_t(color.z);
    }
    Vec3 camera(Vec3 v) const {
        Vec3 p = v - eye;
        return {p.dot(right), p.dot(up), p.dot(forward)};
    }
    Vec3 project(Vec3 p) const {
        return {width * 0.5 + p.x * focal / p.z, height * 0.5 - p.y * focal / p.z, 1 / p.z};
    }
    static double edge(Vec3 a, Vec3 b, double x, double y) {
        return (b.x-a.x) * (y-a.y) - (b.y-a.y) * (x-a.x);
    }
    void triangle(Vec3 a, Vec3 b, Vec3 c, Vec3 color) {
        double area = edge(a, b, c.x, c.y);
        if (std::abs(area) < 1e-9) return;
        // Clamp before converting to int, even for very large off-screen projections.
        int left = int(std::clamp(std::min({a.x, b.x, c.x}), 0., double(width)));
        int top = int(std::clamp(std::min({a.y, b.y, c.y}), 0., double(height)));
        int endX = int(std::ceil(std::clamp(std::max({a.x, b.x, c.x}), 0., double(width))));
        int endY = int(std::ceil(std::clamp(std::max({a.y, b.y, c.y}), 0., double(height))));
        for (int y = top; y < endY; ++y) {
            for (int x = left; x < endX; ++x) {
                double u = edge(b,c,x+0.5,y+0.5) / area;
                double v = edge(c,a,x+0.5,y+0.5) / area;
                double w = 1 - u - v;
                if (u < -1e-10 || v < -1e-10 || w < -1e-10) continue;
                double z = u * a.z + v * b.z + w * c.z;
                int at = y * width + x;
                if (z > depth[at]) {
                    depth[at] = z;
                    pixel(at, color);
                }
            }
        }
    }

    // Sutherland-Hodgman clipping in camera space, before perspective division.
    static int clip(const Vec3* source, int n, Vec3* dest, double plane, bool nearSide) {
        int out = 0;
        for (int i = 0; i < n; ++i) {
            Vec3 a = source[i], b = source[(i + 1) % n];
            bool insideA = nearSide ? a.z >= plane : a.z <= plane;
            bool insideB = nearSide ? b.z >= plane : b.z <= plane;
            if (insideA) dest[out++] = a;
            if (insideA != insideB)
                dest[out++] = a + (b - a) * ((plane - a.z) / (b.z - a.z));
        }
        return out;
    }

    void draw(const Object& obj, const Transform& world) {
        for (const auto& t : meshes[obj.shape]) {
            Vec3 a = world.point(t.a.scaled(obj.size)), b = world.point(t.b.scaled(obj.size));
            Vec3 c = world.point(t.c.scaled(obj.size));
            Vec3 normal = (b - a).cross(c - a);
            if (normal.dot(normal) < 1e-24) continue;
            if (normal.dot(a - world.position) < 0) normal = normal * -1;
            if (normal.dot(eye - a) <= 0) continue;
            Vec3 points[6]{camera(a), camera(b), camera(c)}, tmp[6];
            int n = clip(points, 3, tmp, 0.05, true);
            n = clip(tmp, n, points, 500, false);
            if (n < 3) continue;
            Vec3 color = obj.color * (0.50 + 0.50 * std::max(0., normal.unit().dot(sun)));
            for (int i = 0; i < n; ++i) points[i] = project(points[i]);
            for (int i = 2; i < n; ++i) triangle(points[0], points[i-1], points[i], color);
        }
    }
public:
    Raster(int w, int h) : width(w), height(h), depth(w*h), rgb(w*h*3) {}

    const std::vector<uint8_t>& render(const Scene& scene, int frame) {
        Key k = evaluate(scene.camera, frame);
        eye = k.origin;
        forward = (k.aim - eye).unit();
        right = forward.cross({0,1,0}).unit();
        up = right.cross(forward);
        focal = width * k.lens / 36;
        std::fill(depth.begin(), depth.end(), 0);
        for (int y = 0; y < height; ++y) {
            Vec3 sky = Vec3{28, 37, 57} + Vec3{85, 107, 113} * (double(y) / height);
            for (int x = 0; x < width; ++x) pixel(y * width + x, sky);
        }
        std::vector<Transform> worlds;
        for (const auto& obj : scene.objects) {
            Transform local = transform(evaluate(obj.poses, frame));
            worlds.push_back(obj.parent < 0 ? local : worlds[obj.parent].compose(local));
            draw(obj, worlds.back());
        }
        return rgb;
    }
};
} // namespace guide
