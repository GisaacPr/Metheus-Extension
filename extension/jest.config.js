export default {
    verbose: true,
    transform: {
        '^.+\\.tsx?$': 'ts-jest',
    },
    moduleNameMapper: {
        '^@metheus/common/(.*)$': '<rootDir>/../common/$1',
        '^@metheus/common$': '<rootDir>/../common/index.ts',
        '^@/(.*)$': '<rootDir>/src/$1',
    },
    testEnvironment: 'jsdom',
};
