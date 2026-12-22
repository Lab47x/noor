#include "raster.hpp"
#include <iostream>
#include <string>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main(int argc, char** argv) {
    if (argc == 2 && std::string(argv[1]) == "--version") {
        std::cout << "noor-guide 1.0\n";
        return 0;
    }
    if (argc != 1) return 2;
#ifdef _WIN32
    if (_setmode(_fileno(stdout), _O_BINARY) < 0) return 2;
#endif
    try {
        const auto scene = guide::Reader(std::cin).read();
        guide::Raster raster(scene.width, scene.height);
        for (int i = 0; i < scene.count; ++i) {
            const auto& bytes = raster.render(scene, scene.start + i);
            std::cout.write(reinterpret_cast<const char*>(bytes.data()), std::streamsize(bytes.size()));
            if (!std::cout) return 3;
            std::cerr << "frame " << i+1 << "/" << scene.count << '\n';
        }
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << '\n';
        return 2;
    }
}
