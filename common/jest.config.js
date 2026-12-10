module.exports = {
    verbose: true,
    transform: {
        '^.+\\.ts?$': 'ts-jest',
        // ESM-only dependencies that must be transpiled for jest (both path separators: also works on Windows)
        '^.+[\\\\/]node_modules[\\\\/]@qgustavor[\\\\/]srt-parser[\\\\/].+\\.js$':
            '<rootDir>/__mocks__/esm-to-cjs-transformer.js',
    },
    transformIgnorePatterns: ['/node_modules/(?!@qgustavor/srt-parser/)'],
    testEnvironment: 'jsdom',
    moduleNameMapper: {
        '^@metheus/common/(.*)$': '<rootDir>/$1',
        '^@metheus/common$': '<rootDir>',
        '\\.(css|less)$': '<rootDir>/__mocks__/styleMock.js',
    },
};
